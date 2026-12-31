// Copyright 2026 Mike Simone
// SPDX-License-Identifier: AGPL-3.0-only

// End-to-end tests: the real helper process against FakeBridge.
//   node --test contrib/backchannel/helper/test/

import { GroupBackgrounds } from '../groupBackgrounds.mjs';
import {
  ChatBackgroundSync,
  chatBackgroundBody,
} from '../chatBackgroundSync.mjs';
import { CustomPhotos } from '../customPhotos.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { AUTO_REPLY_MARKER, AutoReply } from '../autoReply.mjs';
import { AutoSave, savedName } from '../autoSave.mjs';
import { Immich, localIso, searchWords } from '../immich.mjs';
import { ContactPhotoRefresh } from '../contactPhotos.mjs';
import { Reminders } from '../reminders.mjs';
import { Transcriber } from '../transcriber.mjs';
import { FakeBridge, makeConversation, makeMessage } from './fake-bridge.mjs';

const HELPER = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'backchannel.mjs'
);

function waitFor(check, timeoutMs = 10_000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      const value = check();
      if (value) {
        resolve(value);
      } else if (Date.now() - started > timeoutMs) {
        reject(new Error('timed out'));
      } else {
        setTimeout(tick, 20);
      }
    };
    tick();
  });
}

// node:http, not fetch, so tests can set Host and Origin freely.
function http(port, { method = 'GET', path, headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        method,
        path,
        headers: {
          host: `127.0.0.1:${port}`,
          ...(Buffer.isBuffer(body)
            ? { 'content-length': String(body.length) }
            : {}),
          ...headers,
        },
      },
      res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({ status: res.statusCode, headers: res.headers, text });
        });
      }
    );
    req.on('error', reject);
    if (body !== undefined) {
      req.write(
        typeof body === 'string' || Buffer.isBuffer(body)
          ? body
          : JSON.stringify(body)
      );
    }
    req.end();
  });
}

const json = { 'content-type': 'application/json' };

// A Unix socket on macOS and Linux, a named pipe on Windows.
function bridgePath(dir) {
  return process.platform === 'win32'
    ? `\\\\.\\pipe\\backchannel-test-${process.pid}-${Math.random()}`
    : join(dir, 'bridge.sock');
}

async function startHelper({ socketPath, port, extraArgs = [] }) {
  const config = mkdtempSync(join(tmpdir(), 'srb-'));
  const child = spawn(
    process.execPath,
    [
      HELPER,
      '--endpoint',
      socketPath,
      '--port',
      String(port),
      '--config',
      config,
      ...extraArgs,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );
  let output = '';
  child.stdout.on('data', d => {
    output += d;
  });
  child.stderr.on('data', d => {
    output += d;
  });
  await waitFor(() => /serving https?:\/\//.test(output));
  const token = readFileSync(join(config, 'token'), 'utf8').trim();
  return {
    child,
    token,
    config,
    output: () => output,
    async stop() {
      child.kill('SIGTERM');
      await new Promise(resolve => child.once('exit', resolve));
      rmSync(config, { recursive: true, force: true });
    },
  };
}

// Opens the event stream and collects events until closed.
function openEvents(port, token) {
  const events = [];
  let req;
  const opened = new Promise((resolve, reject) => {
    req = request(
      {
        host: '127.0.0.1',
        port,
        path: `/${token}/api/events`,
        headers: { host: `127.0.0.1:${port}` },
      },
      res => {
        let buffered = '';
        res.on('data', chunk => {
          buffered += chunk;
          let end;
          while ((end = buffered.indexOf('\n\n')) !== -1) {
            const block = buffered.slice(0, end);
            buffered = buffered.slice(end + 2);
            const type = block.match(/^event: (.*)$/m)?.[1];
            const data = block.match(/^data: (.*)$/m)?.[1];
            if (type) {
              events.push({ type, data: JSON.parse(data) });
            }
          }
        });
        resolve();
      }
    );
    req.on('error', reject);
    req.end();
  });
  return { events, opened, close: () => req.destroy() };
}

describe('the page script', () => {
  // A second top-level function with the same name silently replaces the
  // first one (F21 broke the message hover buttons that way).
  it('declares each top-level function once', () => {
    const source = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js'),
      'utf8'
    );
    const names = [
      ...source.matchAll(/^(?:async )?function\*? *([A-Za-z0-9_$]+)/gm),
    ].map(match => match[1]);
    const repeated = names.filter((name, i) => names.indexOf(name) !== i);
    assert.deepEqual(repeated, []);
  });
});

describe('backchannel helper', () => {
  const dir = mkdtempSync(join(tmpdir(), 'srb-sock-'));
  const socketPath = bridgePath(dir);
  const port = 47_900 + Math.floor(Math.random() * 500);
  const bridge = new FakeBridge();
  const alice = makeConversation({ title: 'Alice', unreadCount: 2 });
  const group = makeConversation({
    title: 'Book club',
    type: 'group',
    memberCount: 4,
  });
  let helper;

  before(async () => {
    bridge.conversations = [alice, group];
    bridge.messages.set(alice.id, [makeMessage(alice.id, { body: 'hi' })]);
    bridge.sendRefusals.set(group.id, 'announcementOnly');
    bridge.attachments.set('m1:0', {
      contentType: 'video/mp4',
      bytes: Buffer.alloc(1_200_000, 7),
    });
    bridge.attachments.set('m1:1', {
      contentType: 'text/html',
      bytes: Buffer.from('<script>alert(1)</script>'),
    });
    bridge.avatars.set(alice.id, {
      avatarVersion: 'v1',
      contentType: 'image/png',
      data: Buffer.from('fake png').toString('base64'),
    });
    await bridge.listen(socketPath);
    helper = await startHelper({ socketPath, port });
    await waitFor(() => /loaded 2 conversations/.test(helper.output()));
  });

  after(async () => {
    await helper.stop();
    await bridge.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('asks for exactly the capabilities it uses', () => {
    const req = bridge.calls.find(c => c.method === 'authorization.request');
    assert.deepEqual(req.params.capabilities.sort(), [
      'attachments.read',
      'contacts.read',
      'conversations.create',
      'conversations.manage',
      'conversations.read',
      'groups.manage',
      'identity.manage',
      'messages.markRead',
      'messages.react',
      'messages.read',
      'messages.send',
      'notifications.manage',
      'settings.manage',
      'typing.read',
      'typing.send',
    ]);
    assert.equal(req.params.displayName, 'Backchannel');
  });

  it('serves the conversation snapshot', async () => {
    const res = await http(port, { path: `/${helper.token}/api/state` });
    assert.equal(res.status, 200);
    const state = JSON.parse(res.text);
    assert.equal(state.state, 'ready');
    assert.deepEqual(
      state.conversations.map(c => c.title),
      ['Alice', 'Book club']
    );
  });

  it('serves the page with a strict content security policy', async () => {
    const res = await http(port, { path: `/${helper.token}/` });
    assert.equal(res.status, 200);
    assert.match(res.text, /<title>Backchannel<\/title>/);
    assert.match(res.headers['content-security-policy'], /default-src 'none'/);
    assert.match(
      res.headers['content-security-policy'],
      /frame-ancestors 'none'/
    );
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
  });

  it("serves Signal's message status icons", async () => {
    for (const name of ['sending', 'sent', 'delivered', 'read', 'failed']) {
      // oxlint-disable-next-line no-await-in-loop
      const res = await http(port, {
        path: `/${helper.token}/status/${name}.svg`,
      });
      assert.equal(res.status, 200);
      assert.equal(res.headers['content-type'], 'image/svg+xml');
    }
  });

  it('redirects /<token> to /<token>/', async () => {
    const res = await http(port, { path: `/${helper.token}` });
    assert.equal(res.status, 308);
    assert.equal(res.headers.location, `/${helper.token}/`);
  });

  describe('refuses requests that could come from elsewhere', () => {
    it('without the token', async () => {
      assert.equal((await http(port, { path: '/' })).status, 404);
      assert.equal((await http(port, { path: '/api/state' })).status, 404);
      const wrong = `${helper.token.slice(0, -1)}x`;
      assert.equal(
        (await http(port, { path: `/${wrong}/api/state` })).status,
        404
      );
    });

    it('with another Host (DNS rebinding)', async () => {
      const res = await http(port, {
        path: `/${helper.token}/api/state`,
        headers: { host: `evil.example:${port}` },
      });
      assert.equal(res.status, 421);
    });

    it('from another origin', async () => {
      const res = await http(port, {
        path: `/${helper.token}/api/state`,
        headers: { origin: 'https://evil.example' },
      });
      assert.equal(res.status, 403);
    });

    it('marked cross-site by the browser', async () => {
      const res = await http(port, {
        path: `/${helper.token}/api/state`,
        headers: { 'sec-fetch-site': 'cross-site' },
      });
      assert.equal(res.status, 403);
    });

    it('POST without a JSON content type (no simple CORS requests)', async () => {
      const res = await http(port, {
        method: 'POST',
        path: `/${helper.token}/api/send`,
        headers: { 'content-type': 'text/plain' },
        body: JSON.stringify({ conversationId: alice.id, body: 'x' }),
      });
      assert.equal(res.status, 415);
      assert.ok(!bridge.calls.some(c => c.method === 'messages.sendText'));
    });

    it('other methods', async () => {
      const res = await http(port, {
        method: 'PUT',
        path: `/${helper.token}/api/state`,
      });
      assert.equal(res.status, 405);
    });
  });

  it('allows same-origin requests from the page', async () => {
    const res = await http(port, {
      path: `/${helper.token}/api/state`,
      headers: {
        origin: `http://127.0.0.1:${port}`,
        'sec-fetch-site': 'same-origin',
      },
    });
    assert.equal(res.status, 200);
  });

  it('lists messages', async () => {
    const res = await http(port, {
      path: `/${helper.token}/api/messages?conversationId=${alice.id}`,
    });
    assert.equal(res.status, 200);
    assert.deepEqual(
      JSON.parse(res.text).messages.map(m => m.body),
      ['hi']
    );
  });

  it('sends, and reports why Signal refused', async () => {
    const ok = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/send`,
      headers: json,
      body: { conversationId: alice.id, body: 'hello there' },
    });
    assert.equal(ok.status, 200);
    assert.equal(JSON.parse(ok.text).message.body, 'hello there');

    const refused = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/send`,
      headers: json,
      body: { conversationId: group.id, body: 'hi all' },
    });
    assert.equal(refused.status, 400);
    assert.equal(JSON.parse(refused.text).error.reason, 'announcementOnly');
  });

  it('replies with a quote', async () => {
    const res = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/send`,
      headers: json,
      body: { conversationId: alice.id, body: 'yes', quoteMessageId: 'q1' },
    });
    assert.equal(res.status, 200);
    const call = bridge.calls.findLast(c => c.method === 'messages.sendText');
    assert.deepEqual(call.params, {
      conversationId: alice.id,
      body: 'yes',
      quoteMessageId: 'q1',
    });
  });

  it('reports what Signal granted', async () => {
    const res = await http(port, { path: `/${helper.token}/api/state` });
    assert.ok(JSON.parse(res.text).capabilities.includes('messages.react'));
  });

  it('serves photos, cached, and 404 without one', async () => {
    const path = `/${helper.token}/api/avatar?conversationId=${alice.id}&v=v1`;
    const first = await http(port, { path });
    assert.equal(first.status, 200);
    assert.equal(first.headers['content-type'], 'image/png');
    assert.equal(first.text, 'fake png');
    assert.match(first.headers['cache-control'], /immutable/);
    await http(port, { path });
    assert.equal(
      bridge.calls.filter(c => c.method === 'conversations.getAvatar').length,
      1
    );
    const none = await http(port, {
      path: `/${helper.token}/api/avatar?conversationId=${group.id}&v=x`,
    });
    assert.equal(none.status, 404);
    const unauthorized = await http(port, {
      path: `/wrong/api/avatar?conversationId=${alice.id}&v=v1`,
    });
    assert.equal(unauthorized.status, 404);
  });

  it('reacts, and serves the quick-reaction bar', async () => {
    const bar = await http(port, { path: `/${helper.token}/api/reactions` });
    assert.deepEqual(JSON.parse(bar.text).emoji[0], '🔥');
    const res = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/react`,
      headers: json,
      body: { messageId: 'm1', emoji: '👍', remove: true },
    });
    assert.equal(res.status, 200);
    const call = bridge.calls.findLast(c => c.method === 'messages.react');
    assert.deepEqual(call.params, {
      messageId: 'm1',
      emoji: '👍',
      remove: true,
    });
  });

  it("serves Signal's full emoji list and recently used emoji", async () => {
    const catalog = await http(port, { path: `/${helper.token}/api/emoji` });
    assert.equal(catalog.status, 200);
    assert.deepEqual(JSON.parse(catalog.text).categories[1].emoji[0], [
      '🦃',
      'turkey',
    ]);
    bridge.recentEmoji = ['😂'];
    const bar = await http(port, { path: `/${helper.token}/api/reactions` });
    assert.deepEqual(JSON.parse(bar.text).recent, ['😂']);
    const used = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/emojiUsed`,
      headers: json,
      body: { emoji: '🦃' },
    });
    assert.equal(used.status, 200);
    assert.deepEqual(bridge.recentEmoji, ['🦃', '😂']);
  });

  it("serves Signal's emoji font", async () => {
    const res = await http(port, {
      path: `/${helper.token}/fonts/emoji.woff2`,
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers['content-type'], 'font/woff2');
    assert.match(res.headers['content-security-policy'], /font-src 'self'/);
  });

  it('streams attachments in chunks, with ranges', async () => {
    const base = `/${helper.token}/api/attachment?messageId=m1&index=0&name=clip.mp4`;
    const whole = await http(port, { path: base });
    assert.equal(whole.status, 200);
    assert.equal(whole.headers['content-type'], 'video/mp4');
    assert.equal(whole.headers['content-length'], '1200000');
    assert.equal(whole.headers['accept-ranges'], 'bytes');
    const part = await http(port, {
      path: base,
      headers: { range: 'bytes=1199990-' },
    });
    assert.equal(part.status, 206);
    assert.equal(
      part.headers['content-range'],
      'bytes 1199990-1199999/1200000'
    );
    assert.equal(part.headers['content-length'], '10');
    const reads = bridge.calls.filter(c => c.method === 'attachments.read');
    assert.ok(reads.every(c => c.params.length <= 512 * 1024));
  });

  it('gives a saved photo an extension from its type', async () => {
    const res = await http(port, {
      path: `/${helper.token}/api/attachment?messageId=m1&index=0&name=attachment`,
    });
    assert.equal(res.status, 200);
    assert.match(
      res.headers['content-disposition'],
      /filename\*=UTF-8''attachment\.\w+$/
    );
    const named = await http(port, {
      path: `/${helper.token}/api/attachment?messageId=m1&index=0&name=cat.jpeg`,
    });
    assert.match(named.headers['content-disposition'], /''cat\.jpeg$/);
  });

  it('never serves a chat file as a page', async () => {
    const res = await http(port, {
      path: `/${helper.token}/api/attachment?messageId=m1&index=1&name=x.html`,
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers['content-type'], 'application/octet-stream');
    assert.match(res.headers['content-disposition'], /^attachment;/);
  });

  it('serves thumbnails and asks Signal to download', async () => {
    const thumb = await http(port, {
      path: `/${helper.token}/api/thumbnail?messageId=m1&index=0`,
    });
    assert.equal(thumb.status, 200);
    assert.equal(thumb.headers['content-type'], 'image/webp');
    const missing = await http(port, {
      path: `/${helper.token}/api/attachment?messageId=nope&index=0`,
    });
    assert.equal(missing.status, 404);
    const download = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/download`,
      headers: json,
      body: { messageId: 'm1' },
    });
    assert.equal(download.status, 200);
  });

  it('asks for link preview images by preview index', async () => {
    const thumb = await http(port, {
      path: `/${helper.token}/api/thumbnail?messageId=m1&preview=0`,
    });
    assert.equal(thumb.status, 200);
    const call = bridge.calls.findLast(
      c => c.method === 'attachments.getThumbnail'
    );
    assert.deepEqual(call.params, { messageId: 'm1', preview: 0 });
  });

  it("lists a chat's media for the gallery", async () => {
    const conversationId = bridge.conversations[0].id;
    const res = await http(port, {
      path: `/${helper.token}/api/media?${new URLSearchParams({
        conversationId,
        kind: 'media',
        cursor: '12.34',
      })}`,
    });
    assert.equal(res.status, 200);
    const call = bridge.calls.findLast(c => c.method === 'media.list');
    assert.deepEqual(call.params, {
      conversationId,
      kind: 'media',
      limit: 60,
      cursor: '12.34',
    });
    assert.deepEqual(Object.keys(JSON.parse(res.text)).sort(), [
      'items',
      'messages',
      'nextCursor',
    ]);
  });

  it('lists and accepts changed safety numbers', async () => {
    const conversationId = bridge.conversations[0].id;
    const contact = { conversationId: 'c-1', title: 'Pat' };
    bridge.untrusted.set(conversationId, [contact]);
    const list = await http(port, {
      path: `/${helper.token}/api/safetyNumbers?${new URLSearchParams({
        conversationId,
      })}`,
    });
    assert.deepEqual(JSON.parse(list.text).contacts, [contact]);
    const accept = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/safetyNumbers/accept`,
      headers: json,
      body: { conversationId, contactIds: ['c-1'] },
    });
    assert.equal(accept.status, 200);
    const call = bridge.calls.findLast(
      c => c.method === 'safetyNumbers.accept'
    );
    assert.deepEqual(call.params, { conversationId, contactIds: ['c-1'] });
  });

  it("returns a message's edit history", async () => {
    const versions = [
      {
        sentAt: 2,
        body: 'hi there',
        mentions: [],
        formatting: [],
        attachmentCount: 0,
      },
      {
        sentAt: 1,
        body: 'hi',
        mentions: [],
        formatting: [],
        attachmentCount: 0,
      },
    ];
    bridge.editHistory = new Map([['m-1', versions]]);
    const res = await http(port, {
      path: `/${helper.token}/api/editHistory?messageId=m-1`,
    });
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.text).versions, versions);
  });

  it('serves message info (F67)', async () => {
    const info = {
      direction: 'outgoing',
      sentAt: 5,
      receivedAt: null,
      recipients: [
        { conversationId: 'c-2', title: 'Ann', status: 'read', updatedAt: 9 },
      ],
    };
    bridge.messageDetails = new Map([['m-1', info]]);
    const res = await http(port, {
      path: `/${helper.token}/api/messageInfo?messageId=m-1`,
    });
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.text), info);
  });

  it('imports contacts and sets which photo a chat shows', async () => {
    const before = bridge.contactSyncs ?? 0;
    const sync = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/contacts/sync`,
      headers: json,
      body: {},
    });
    assert.equal(sync.status, 200);
    assert.equal(typeof JSON.parse(sync.text).syncedAt, 'number');
    assert.equal(bridge.contactSyncs, before + 1);
    const conversationId = bridge.conversations[0].id;
    const change = { action: 'photoSource', value: 'contact' };
    const res = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/conversation`,
      headers: json,
      body: { conversationId, change },
    });
    assert.equal(res.status, 200);
    const call = bridge.calls.findLast(
      c => c.method === 'conversations.update'
    );
    assert.deepEqual(call.params, { conversationId, change });
  });

  it("lists Signal's chat folders and searches unread only", async () => {
    bridge.chatFolders = [
      {
        id: 'f1',
        name: 'Family',
        all: false,
        showOnlyUnread: false,
        showMutedChats: true,
        includeAllIndividualChats: false,
        includeAllGroupChats: false,
        includedConversationIds: [],
        excludedConversationIds: [],
      },
    ];
    const res = await http(port, {
      path: `/${helper.token}/api/chatFolders`,
    });
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(res.text).folders[0].name, 'Family');
    bridge.chatFolders = [];
    await http(port, {
      path: `/${helper.token}/api/search?${new URLSearchParams({
        q: 'hi',
        unread: '1',
      })}`,
    });
    const call = bridge.calls.findLast(c => c.method === 'messages.search');
    assert.deepEqual(call.params, { query: 'hi', onlyUnread: true });
  });

  it('asks Signal for link previews and sends the one shown', async () => {
    bridge.linkPreviews.set('https://example.com/a', {
      title: 'Example',
      description: null,
      domain: 'example.com',
      date: null,
      image: null,
    });
    const res = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/linkPreview`,
      headers: json,
      body: { text: 'see https://example.com/a', exclude: [] },
    });
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(res.text).preview.title, 'Example');
    const fetchCall = bridge.calls.findLast(
      c => c.method === 'linkPreviews.fetch'
    );
    assert.deepEqual(fetchCall.params, { text: 'see https://example.com/a' });

    await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/send`,
      headers: json,
      body: {
        conversationId: bridge.conversations[0].id,
        body: 'see https://example.com/a',
        linkPreviewUrl: 'https://example.com/a',
      },
    });
    const send = bridge.calls.findLast(c => c.method === 'messages.sendText');
    assert.equal(send.params.linkPreviewUrl, 'https://example.com/a');
  });

  it("asks for a quote's thumbnail by the replying message", async () => {
    const thumb = await http(port, {
      path: `/${helper.token}/api/thumbnail?messageId=m1&quote=1&width=160`,
    });
    assert.equal(thumb.status, 200);
    const call = bridge.calls.findLast(
      c => c.method === 'attachments.getThumbnail'
    );
    assert.deepEqual(call.params, { messageId: 'm1', quote: true, width: 160 });
  });

  it('asks for previews as wide as the page draws them, within limits', async () => {
    for (const [asked, sent] of [
      ['480', 480],
      ['99999', 1600],
      ['x', undefined],
    ]) {
      // oxlint-disable-next-line no-await-in-loop
      await http(port, {
        path: `/${helper.token}/api/thumbnail?messageId=m1&index=0&width=${asked}`,
      });
      const call = bridge.calls.findLast(
        c => c.method === 'attachments.getThumbnail'
      );
      assert.equal(call.params.width, sent);
    }
  });

  it('edits and deletes', async () => {
    const edit = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/edit`,
      headers: json,
      body: { messageId: 'm1', body: 'fixed' },
    });
    assert.equal(edit.status, 200);
    assert.deepEqual(
      bridge.calls.findLast(c => c.method === 'messages.edit').params,
      { messageId: 'm1', body: 'fixed' }
    );
    for (const forEveryone of [true, undefined]) {
      // oxlint-disable-next-line no-await-in-loop
      const res = await http(port, {
        method: 'POST',
        path: `/${helper.token}/api/delete`,
        headers: json,
        body: { messageId: 'm1', forEveryone },
      });
      assert.equal(res.status, 200);
      assert.deepEqual(
        bridge.calls.findLast(c => c.method === 'messages.delete').params,
        { messageId: 'm1', forEveryone: forEveryone === true }
      );
    }
  });

  it('uploads a file in chunks and sends it', async () => {
    const bytes = Buffer.alloc(1_200_000, 7);
    const res = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/upload?contentType=image%2Fpng&name=shot.png`,
      headers: { 'Content-Type': 'application/octet-stream' },
      body: bytes,
    });
    assert.equal(res.status, 200);
    const { uploadId } = JSON.parse(res.text);
    const upload = bridge.uploads.get(uploadId);
    assert.equal(upload.size, bytes.length);
    assert.equal(upload.fileName, 'shot.png');
    assert.ok(Buffer.concat(upload.bytes).equals(bytes));
    assert.ok(upload.bytes.every(chunk => chunk.length <= 512 * 1024));

    const sent = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/send`,
      headers: json,
      body: { conversationId: 'c1', body: '', attachmentUploadIds: [uploadId] },
    });
    assert.equal(sent.status, 200);
    assert.deepEqual(
      bridge.calls.findLast(c => c.method === 'messages.sendText').params,
      { conversationId: 'c1', body: '', attachmentUploadIds: [uploadId] }
    );
  });

  it('sends a scheduled message with its file when it comes due', async () => {
    const conversationId = bridge.conversations[0].id;
    const bytes = Buffer.alloc(700_000, 3);
    const file = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/scheduleFile?contentType=image%2Fpng&name=later.png`,
      headers: { 'Content-Type': 'application/octet-stream' },
      body: bytes,
    });
    assert.equal(file.status, 200);
    const meta = JSON.parse(file.text);
    const scheduled = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/schedule`,
      headers: json,
      body: {
        conversationId,
        sendAt: Date.now() + 1500,
        body: 'see you then',
        files: [meta],
      },
    });
    assert.equal(scheduled.status, 200);
    const list = JSON.parse(
      (
        await http(port, {
          path: `/${helper.token}/api/scheduled?conversationId=${conversationId}`,
        })
      ).text
    );
    assert.equal(list.items.length, 1);
    assert.equal(list.counts[conversationId], 1);

    const before = bridge.calls.filter(
      c => c.method === 'messages.sendText'
    ).length;
    await waitFor(
      () =>
        bridge.calls.filter(c => c.method === 'messages.sendText').length >
        before,
      5000
    );
    const send = bridge.calls.findLast(c => c.method === 'messages.sendText');
    assert.equal(send.params.body, 'see you then');
    const upload = bridge.uploads.get(send.params.attachmentUploadIds[0]);
    assert.ok(Buffer.concat(upload.bytes).equals(bytes));
    await waitFor(
      () => !existsSync(join(helper.config, 'scheduled-files', meta.fileId))
    );
    const after = JSON.parse(
      (await http(port, { path: `/${helper.token}/api/scheduled` })).text
    );
    assert.deepEqual(after.items, []);
  });

  it('edits, sends now and deletes scheduled messages', async () => {
    const conversationId = bridge.conversations[0].id;
    const add = async () =>
      JSON.parse(
        (
          await http(port, {
            method: 'POST',
            path: `/${helper.token}/api/schedule`,
            headers: json,
            body: {
              conversationId,
              sendAt: Date.now() + 3_600_000,
              body: 'later',
            },
          })
        ).text
      ).item;
    const first = await add();
    const edited = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/scheduled/update`,
      headers: json,
      body: { id: first.id, body: 'much later' },
    });
    assert.equal(JSON.parse(edited.text).item.body, 'much later');
    await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/scheduled/sendNow`,
      headers: json,
      body: { id: first.id },
    });
    const send = bridge.calls.findLast(c => c.method === 'messages.sendText');
    assert.equal(send.params.body, 'much later');

    const second = await add();
    await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/scheduled/delete`,
      headers: json,
      body: { id: second.id },
    });
    const list = JSON.parse(
      (await http(port, { path: `/${helper.token}/api/scheduled` })).text
    );
    assert.deepEqual(list.items, []);
    const unknown = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/schedule`,
      headers: json,
      body: { conversationId: 'nope', sendAt: Date.now(), body: 'x' },
    });
    assert.equal(unknown.status, 404);
  });

  it('takes uploads only as application/octet-stream', async () => {
    const res = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/upload?contentType=image%2Fpng`,
      headers: { 'Content-Type': 'text/plain' },
      body: Buffer.from('x'),
    });
    assert.equal(res.status, 415);
    const elsewhere = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/send`,
      headers: { 'Content-Type': 'application/octet-stream' },
      body: Buffer.from('{}'),
    });
    assert.equal(elsewhere.status, 415);
  });

  it('forwards to any number of chats and reports each', async () => {
    const ids = Array.from({ length: 40 }, (_, i) => `c${i}`);
    bridge.sendRefusals.set('c3', 'blocked');
    const res = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/forward`,
      headers: json,
      body: { messageId: 'm1', conversationIds: ids },
    });
    bridge.sendRefusals.delete('c3');
    assert.equal(res.status, 200);
    const { results } = JSON.parse(res.text);
    assert.equal(results.length, 40);
    assert.deepEqual(results[3], {
      conversationId: 'c3',
      ok: false,
      reason: 'blocked',
    });
  });

  it('forwards several messages as one (F69)', async () => {
    const edit = { body: 'a\nb', attachmentIndexes: [0, 2] };
    const res = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/forward`,
      headers: json,
      body: {
        messageId: 'm1',
        conversationIds: ['c1'],
        edit,
        combine: ['m2', 'm3'],
      },
    });
    assert.equal(res.status, 200);
    const call = bridge.calls.findLast(c => c.method === 'messages.forward');
    assert.deepEqual(call.params.combine, ['m2', 'm3']);
    assert.deepEqual(call.params.edit, edit);
  });

  it('sends a poll to many chats and votes', async () => {
    const ids = ['p0', 'p1', 'p2'];
    bridge.sendRefusals.set('p1', 'pollsNotSupported');
    const res = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/pollSend`,
      headers: json,
      body: {
        conversationIds: ids,
        question: 'Lunch?',
        options: ['Tacos', 'Pho'],
        allowMultiple: 'yes',
      },
    });
    bridge.sendRefusals.delete('p1');
    assert.equal(res.status, 200);
    const { results } = JSON.parse(res.text);
    assert.deepEqual(
      results.map(result => result.ok),
      [true, false, true]
    );
    const send = bridge.calls.findLast(c => c.method === 'polls.send');
    // Only a real true allows several answers.
    assert.equal(send.params.allowMultiple, false);

    const vote = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/pollVote`,
      headers: json,
      body: { messageId: 'm1', optionIndexes: [1] },
    });
    assert.equal(vote.status, 200);
    assert.deepEqual(
      bridge.calls.findLast(c => c.method === 'polls.vote').params,
      { messageId: 'm1', optionIndexes: [1] }
    );
  });

  it('lists group members and sends mentions', async () => {
    bridge.members.set('g1', [
      { conversationId: 'c-bill', author: { title: 'Bill Smith' } },
    ]);
    const list = await http(port, {
      path: `/${helper.token}/api/members?conversationId=g1`,
    });
    assert.equal(list.status, 200);
    assert.equal(JSON.parse(list.text).members[0].conversationId, 'c-bill');

    const mentions = [{ start: 3, conversationId: 'c-bill' }];
    const res = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/send`,
      headers: json,
      body: { conversationId: 'g1', body: 'hi \uFFFC', mentions },
    });
    assert.equal(res.status, 200);
    const call = bridge.calls.findLast(c => c.method === 'messages.sendText');
    assert.deepEqual(call.params.mentions, mentions);
  });

  it("reads and changes Signal's settings", async () => {
    const got = await http(port, { path: `/${helper.token}/api/settings` });
    assert.equal(got.status, 200);
    assert.equal(JSON.parse(got.text).settings.readReceipts, true);

    const changed = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/settings`,
      headers: json,
      body: { key: 'readReceipts', value: false },
    });
    assert.equal(changed.status, 200);
    assert.equal(JSON.parse(changed.text).settings.readReceipts, false);
    const call = bridge.calls.findLast(c => c.method === 'settings.set');
    assert.deepEqual(call.params, { key: 'readReceipts', value: false });
  });

  it('serves chat details', async () => {
    bridge.details.set('c1', { conversationId: 'c1', title: 'Lydia' });
    const res = await http(port, {
      path: `/${helper.token}/api/details?conversationId=c1`,
    });
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(res.text).details.title, 'Lydia');
  });

  it('sends voice notes as Signal records them', async () => {
    const voiceNote = { durationSeconds: 2, waveform: [0, 255] };
    const params = new URLSearchParams({
      contentType: 'audio/mpeg',
      voiceNote: JSON.stringify(voiceNote),
    });
    const res = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/upload?${params}`,
      headers: { 'Content-Type': 'application/octet-stream' },
      body: Buffer.from('ID3 fake mp3'),
    });
    assert.equal(res.status, 200);
    const call = bridge.calls.findLast(
      c => c.method === 'attachments.uploadBegin'
    );
    assert.deepEqual(call.params.voiceNote, voiceNote);
    const bad = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/upload?contentType=audio%2Fmpeg&voiceNote=%7B`,
      headers: { 'Content-Type': 'application/octet-stream' },
      body: Buffer.from('x'),
    });
    assert.equal(bad.status, 400);
  });

  it('serves the voice note encoder only when the image has it', async () => {
    const res = await http(port, { path: `/${helper.token}/mp3Encoder.js` });
    assert.equal(res.status, 404);
  });

  it("passes Signal's compose button on", async () => {
    bridge.contacts = [{ conversationId: 'k1', title: 'Kim' }];
    let res = await http(port, {
      path: `/${helper.token}/api/contacts?forGroup=1`,
    });
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(res.text).contacts[0].title, 'Kim');
    let call = bridge.calls.findLast(c => c.method === 'contacts.list');
    assert.deepEqual(call.params, { forGroup: true });

    res = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/find`,
      headers: json,
      body: { query: 'nobody.01' },
    });
    assert.equal(JSON.parse(res.text).error.code, 'NOT_FOUND');

    const group = { name: 'Book club', memberIds: ['k1'], extra: 1 };
    res = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/groups?group=${encodeURIComponent(
        JSON.stringify(group)
      )}`,
      headers: { 'Content-Type': 'application/octet-stream' },
      body: Buffer.alloc(0),
    });
    assert.equal(res.status, 200);
    call = bridge.calls.findLast(c => c.method === 'groups.create');
    assert.deepEqual(call.params, { name: 'Book club', memberIds: ['k1'] });
  });

  it('remembers private replies and finds quoted messages', async () => {
    let res = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/send`,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        conversationId: 'c1',
        body: 'about that',
        quoteMessageId: 'g-msg',
        privateReplyFrom: 'g1',
      }),
    });
    assert.equal(res.status, 200);
    const sent = JSON.parse(res.text).message;
    const call = bridge.calls.findLast(c => c.method === 'messages.sendText');
    assert.equal(call.params.privateReplyFrom, undefined);
    assert.equal(call.params.quoteMessageId, 'g-msg');
    for (const conversationId of ['g1', 'c1']) {
      res = await http(port, {
        path: `/${helper.token}/api/privateReplies?conversationId=${conversationId}`,
      });
      assert.deepEqual(JSON.parse(res.text).links, [
        {
          groupConversationId: 'g1',
          groupMessageId: 'g-msg',
          dmConversationId: 'c1',
          replyMessageId: sent.id,
        },
      ]);
    }
    res = await http(port, {
      path: `/${helper.token}/api/privateReplies?conversationId=other`,
    });
    assert.deepEqual(JSON.parse(res.text).links, []);

    bridge.quoteLocations.set(sent.id, {
      conversationId: 'g1',
      messageId: 'g-msg',
    });
    res = await http(port, {
      path: `/${helper.token}/api/locateQuote?messageId=${sent.id}`,
    });
    assert.deepEqual(JSON.parse(res.text), {
      conversationId: 'g1',
      messageId: 'g-msg',
    });
  });

  it('changes groups', async () => {
    let res = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/group`,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        conversationId: 'g1',
        change: { action: 'setAdmin', memberId: 'k1', admin: true },
        extra: 1,
      }),
    });
    assert.equal(res.status, 200);
    let call = bridge.calls.findLast(c => c.method === 'groups.update');
    assert.deepEqual(call.params, {
      conversationId: 'g1',
      change: { action: 'setAdmin', memberId: 'k1', admin: true },
    });

    const info = { conversationId: 'g1', name: 'Books', photo: 'set' };
    res = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/groupInfo?info=${encodeURIComponent(
        JSON.stringify(info)
      )}`,
      headers: { 'Content-Type': 'application/octet-stream' },
      body: Buffer.from([1, 2, 3]),
    });
    assert.equal(res.status, 200);
    call = bridge.calls.findLast(c => c.method === 'groups.update');
    assert.deepEqual(call.params, {
      conversationId: 'g1',
      change: { action: 'setInfo', name: 'Books', avatar: 'AQID' },
    });

    res = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/groupInfo?info=${encodeURIComponent(
        JSON.stringify({ conversationId: 'g1', photo: 'remove' })
      )}`,
      headers: { 'Content-Type': 'application/octet-stream' },
      body: Buffer.alloc(0),
    });
    call = bridge.calls.findLast(c => c.method === 'groups.update');
    assert.deepEqual(call.params.change, { action: 'setInfo', avatar: null });

    // A photo to set needs bytes.
    res = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/groupInfo?info=${encodeURIComponent(
        JSON.stringify({ conversationId: 'g1', photo: 'set' })
      )}`,
      headers: { 'Content-Type': 'application/octet-stream' },
      body: Buffer.alloc(0),
    });
    assert.equal(res.status, 400);
  });

  it('searches messages, in all chats or one', async () => {
    const res = await http(port, {
      path: `/${helper.token}/api/search?q=hello&conversationId=c1`,
    });
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(JSON.parse(res.text).results));
    const call = bridge.calls.findLast(c => c.method === 'messages.search');
    assert.deepEqual(call.params, { query: 'hello', conversationId: 'c1' });
  });

  it('pages newer messages only after a cursor', async () => {
    await http(port, {
      path: `/${helper.token}/api/messages?conversationId=c1&newer=1`,
    });
    let call = bridge.calls.findLast(c => c.method === 'messages.list');
    assert.equal(call.params.newer, undefined);
    await http(port, {
      path: `/${helper.token}/api/messages?conversationId=c1&cursor=m1&newer=1`,
    });
    call = bridge.calls.findLast(c => c.method === 'messages.list');
    assert.equal(call.params.newer, true);
  });

  it('passes chat menu changes on', async () => {
    const change = { action: 'mute', durationMs: 3_600_000 };
    const res = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/conversation`,
      headers: json,
      body: { conversationId: 'c1', change, extra: true },
    });
    assert.equal(res.status, 200);
    const call = bridge.calls.findLast(
      c => c.method === 'conversations.update'
    );
    assert.deepEqual(call.params, { conversationId: 'c1', change });
  });

  it('subscribes to typing and passes typing on', async () => {
    const sub = bridge.calls.findLast(c => c.method === 'events.subscribe');
    assert.deepEqual(sub.params.topics, [
      'conversations',
      'messages',
      'typing',
    ]);
    const res = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/typing`,
      headers: json,
      body: { conversationId: 'c1', typing: true, extra: 1 },
    });
    assert.equal(res.status, 200);
    const call = bridge.calls.findLast(
      c => c.method === 'conversations.setTyping'
    );
    assert.deepEqual(call.params, { conversationId: 'c1', typing: true });
  });

  it('reads and saves the profile, and changes its photo', async () => {
    const got = await http(port, { path: `/${helper.token}/api/profile` });
    assert.equal(JSON.parse(got.text).profile.firstName, 'Mike');

    const saved = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/profile`,
      headers: json,
      body: {
        firstName: 'Mike',
        familyName: 'S',
        aboutText: 'Hi',
        aboutEmoji: '',
        username: 'not.passed',
      },
    });
    assert.equal(saved.status, 200);
    const call = bridge.calls.findLast(c => c.method === 'profile.set');
    assert.deepEqual(call.params, {
      firstName: 'Mike',
      familyName: 'S',
      aboutText: 'Hi',
      aboutEmoji: '',
    });

    const photo = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
    const changed = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/profilePhoto`,
      headers: { 'content-type': 'application/octet-stream' },
      body: photo,
    });
    assert.equal(changed.status, 200);
    assert.equal(bridge.profilePhoto, photo.toString('base64'));

    const removed = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/profilePhoto`,
      headers: { 'content-type': 'application/octet-stream' },
      body: Buffer.alloc(0),
    });
    assert.equal(removed.status, 200);
    assert.equal(bridge.profilePhoto, null);

    const tooBig = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/profilePhoto`,
      headers: { 'content-type': 'application/octet-stream' },
      body: Buffer.alloc(700 * 1024),
    });
    assert.equal(tooBig.status, 413);
  });

  it('keeps auto-reply and auto-save choices', async () => {
    const reply = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/autoReply`,
      headers: json,
      body: { enabled: true, text: 'Away', cooldownHours: 999 },
    });
    assert.equal(reply.status, 200);
    assert.deepEqual(JSON.parse(reply.text), {
      enabled: true,
      text: 'Away',
      cooldownHours: 12,
    });
    const save = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/autoSave`,
      headers: json,
      body: { all: false, chats: [alice.id, alice.id, 3] },
    });
    assert.deepEqual(JSON.parse(save.text), {
      all: false,
      chats: [alice.id],
      skip: [],
    });
    const read = await http(port, { path: `/${helper.token}/api/autoSave` });
    assert.deepEqual(JSON.parse(read.text).chats, [alice.id]);
    await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/autoReply`,
      headers: json,
      body: { enabled: false, text: 'Away', cooldownHours: 12 },
    });
  });

  it('keeps blur choices and deletes just one attachment', async () => {
    const saved = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/viewPrefs`,
      headers: json,
      body: { blurAll: true, blurChats: [alice.id, alice.id, 7] },
    });
    assert.equal(saved.status, 200);
    assert.deepEqual(JSON.parse(saved.text), {
      blurAll: true,
      blurChats: [alice.id],
    });
    const read = await http(port, { path: `/${helper.token}/api/viewPrefs` });
    assert.equal(JSON.parse(read.text).blurAll, true);

    const del = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/delete`,
      headers: json,
      body: { messageId: 'm1', forEveryone: false, attachmentIndex: 2 },
    });
    assert.equal(del.status, 200);
    assert.deepEqual(
      bridge.calls.findLast(c => c.method === 'messages.delete').params,
      { messageId: 'm1', forEveryone: false, attachmentIndex: 2 }
    );
  });

  it('searches GIFs, serves their MP4s and uploads one as a GIF', async () => {
    const mp4 = Buffer.alloc(600 * 1024, 7);
    bridge.gifs = [
      {
        id: 'g1',
        title: 'cat dance',
        description: '',
        preview: {
          url: 'https://media.giphy.com/p.mp4',
          width: 200,
          height: 150,
        },
        original: {
          url: 'https://media.giphy.com/o.mp4',
          width: 480,
          height: 360,
        },
      },
    ];
    bridge.gifFiles.set('https://media.giphy.com/o.mp4', mp4);
    const found = await http(port, {
      path: `/${helper.token}/api/gifs?q=cat&offset=30`,
    });
    assert.equal(found.status, 200);
    assert.equal(JSON.parse(found.text).gifs[0].id, 'g1');
    assert.deepEqual(
      bridge.calls.findLast(c => c.method === 'gifs.search').params,
      { query: 'cat', offset: 30 }
    );

    const file = await http(port, {
      path: `/${helper.token}/api/gif?url=${encodeURIComponent('https://media.giphy.com/o.mp4')}`,
    });
    assert.equal(file.status, 200);
    assert.equal(file.headers['content-type'], 'video/mp4');
    assert.equal(Number(file.headers['content-length']), mp4.length);

    const up = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/upload?contentType=video%2Fmp4&name=gif.mp4&gif=1`,
      headers: { 'Content-Type': 'application/octet-stream' },
      body: Buffer.from('mp4'),
    });
    assert.equal(up.status, 200);
    assert.equal(
      bridge.calls.findLast(c => c.method === 'attachments.uploadBegin').params
        .gif,
      true
    );
  });

  it('lists sticker packs, serves their images and sends stickers', async () => {
    bridge.stickers = {
      packs: [
        {
          id: 'abcd',
          title: 'Pepe',
          author: 'Frog',
          coverStickerId: 0,
          stickers: [{ id: 0, emoji: '😲' }],
        },
      ],
      recents: [{ packId: 'abcd', stickerId: 0, emoji: '😲' }],
    };
    const list = await http(port, { path: `/${helper.token}/api/stickers` });
    assert.equal(list.status, 200);
    assert.equal(JSON.parse(list.text).packs[0].title, 'Pepe');

    const image = await http(port, {
      path: `/${helper.token}/api/stickerImage?packId=abcd&stickerId=0&width=96`,
    });
    assert.equal(image.status, 200);
    assert.equal(image.headers['content-type'], 'image/webp');
    const read = bridge.calls.findLast(c => c.method === 'stickers.getImage');
    assert.deepEqual(read.params, { packId: 'abcd', stickerId: 0, width: 96 });

    const fav = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/stickerFavorite`,
      headers: json,
      body: { packId: 'abcd', stickerId: 0, favorite: true },
    });
    assert.equal(fav.status, 200);
    assert.deepEqual(
      bridge.calls.findLast(c => c.method === 'stickers.setFavorite').params,
      { packId: 'abcd', stickerId: 0, favorite: true }
    );

    const sent = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/sendSticker`,
      headers: json,
      body: { conversationId: alice.id, packId: 'abcd', stickerId: 0 },
    });
    assert.equal(sent.status, 200);
    const send = bridge.calls.findLast(
      c => c.method === 'messages.sendSticker'
    );
    assert.deepEqual(send.params, {
      conversationId: alice.id,
      packId: 'abcd',
      stickerId: 0,
    });

    await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/sendSticker`,
      headers: json,
      body: {
        conversationId: alice.id,
        packId: 'abcd',
        stickerId: 0,
        quoteMessageId: 'm1',
      },
    });
    const reply = bridge.calls.findLast(
      c => c.method === 'messages.sendSticker'
    );
    assert.equal(reply.params.quoteMessageId, 'm1');
  });

  it("manages sticker packs as Signal's Stickers screen does", async () => {
    bridge.stickerManager.packs = [
      {
        id: 'aa',
        title: 'Mine',
        author: 'Me',
        coverStickerId: 0,
        stickerCount: 3,
        installed: true,
      },
      {
        id: 'bb',
        title: 'Got',
        author: '',
        coverStickerId: null,
        stickerCount: 1,
        installed: false,
      },
    ];
    const get = async () =>
      JSON.parse(
        (await http(port, { path: `/${helper.token}/api/stickerManager` })).text
      );
    let data = await get();
    assert.deepEqual(
      [data.installed.map(p => p.id), data.received.map(p => p.id)],
      [['aa'], ['bb']]
    );
    const change = (packId, action) =>
      http(port, {
        method: 'POST',
        path: `/${helper.token}/api/stickerPack`,
        headers: json,
        body: { packId, action },
      });
    assert.equal((await change('bb', 'install')).status, 200);
    assert.equal((await change('aa', 'hide')).status, 200);
    data = await get();
    assert.deepEqual(
      data.installed.map(p => p.id),
      ['bb']
    );
    assert.deepEqual(data.received, []);
    assert.equal((await change('zz', 'install')).status, 404);
  });

  it('keeps starred messages in the helper', async () => {
    const kept = makeMessage(alice.id, { body: 'keep this' });
    bridge.messages.set(alice.id, [
      ...(bridge.messages.get(alice.id) ?? []),
      kept,
    ]);
    const star = starred =>
      http(port, {
        method: 'POST',
        path: `/${helper.token}/api/star`,
        headers: json,
        body: { messageId: kept.id, conversationId: alice.id, starred },
      });
    assert.equal((await star(true)).status, 200);
    const ids = await http(port, { path: `/${helper.token}/api/starIds` });
    assert.deepEqual(JSON.parse(ids.text).ids, [kept.id]);
    const list = await http(port, {
      path: `/${helper.token}/api/stars?conversationId=${alice.id}`,
    });
    const { items } = JSON.parse(list.text);
    assert.equal(items.length, 1);
    assert.equal(items[0].message.body, 'keep this');
    // Kept past any timer, and not deleted until unstarred (F63).
    assert.deepEqual(
      bridge.calls.findLast(c => c.method === 'messages.keep').params,
      { messageId: kept.id, keep: true }
    );
    const del = () =>
      http(port, {
        method: 'POST',
        path: `/${helper.token}/api/delete`,
        headers: json,
        body: { messageId: kept.id, forEveryone: false },
      });
    const refused = await del();
    assert.equal(refused.status, 409);
    assert.equal(JSON.parse(refused.text).error.code, 'STARRED');
    const deleteChat = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/conversation`,
      headers: json,
      body: { conversationId: alice.id, change: { action: 'delete' } },
    });
    assert.equal(deleteChat.status, 409);
    assert.equal(JSON.parse(deleteChat.text).error.code, 'STARRED');
    await star(false);
    assert.deepEqual(
      bridge.calls.findLast(c => c.method === 'messages.keep').params,
      { messageId: kept.id, keep: false }
    );
    assert.equal((await del()).status, 200);
    const after = await http(port, { path: `/${helper.token}/api/starIds` });
    assert.deepEqual(JSON.parse(after.text).ids, []);
  });

  it('keeps reminders and keyword alerts in the helper', async () => {
    const at = Date.now() + 60 * 60 * 1000;
    const added = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/reminder`,
      headers: json,
      body: {
        conversationId: alice.id,
        messageId: 'm-1',
        at,
        preview: 'call mom',
      },
    });
    assert.equal(added.status, 200);
    const { reminder } = JSON.parse(added.text);
    assert.equal(reminder.due, false);
    const listed = await http(port, { path: `/${helper.token}/api/reminders` });
    assert.equal(JSON.parse(listed.text).reminders[0].preview, 'call mom');
    const past = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/reminder`,
      headers: json,
      body: {
        conversationId: alice.id,
        messageId: 'm-1',
        at: Date.now() - 3600_000,
      },
    });
    assert.equal(past.status, 400);
    await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/reminder`,
      headers: json,
      body: { removeId: reminder.id },
    });
    const empty = await http(port, { path: `/${helper.token}/api/reminders` });
    assert.deepEqual(JSON.parse(empty.text).reminders, []);

    const saved = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/keywords`,
      headers: json,
      body: { words: [' Pizza', 'pizza', '', 'urgent '] },
    });
    assert.deepEqual(JSON.parse(saved.text).words, ['Pizza', 'urgent']);
    const read = await http(port, { path: `/${helper.token}/api/keywords` });
    assert.deepEqual(JSON.parse(read.text).words, ['Pizza', 'urgent']);
  });

  it('proxies Immich and never hands back the key', async () => {
    const seen = [];
    const immich = createServer(async (req, res) => {
      seen.push({ method: req.method, url: req.url });
      if (req.url.startsWith('/api/auth/') || req.url === '/api/api-keys') {
        let raw = '';
        req.on('data', d => (raw += d));
        req.on('end', () => {
          const body = raw ? JSON.parse(raw) : {};
          res.setHeader('content-type', 'application/json');
          if (req.url === '/api/auth/login') {
            if (body.password !== 'pw') {
              res.writeHead(401).end('{}');
              return;
            }
            res.end(JSON.stringify({ accessToken: 'tok' }));
          } else if (req.url === '/api/api-keys') {
            assert.equal(req.headers.authorization, 'Bearer tok');
            assert.ok(body.permissions.includes('asset.upload'));
            res.end(JSON.stringify({ secret: 'secret-key' }));
          } else {
            res.end('{}');
          }
        });
        return;
      }
      if (req.headers['x-api-key'] !== 'secret-key') {
        res.writeHead(401).end();
        return;
      }
      res.setHeader('content-type', 'application/json');
      // Recent reads the timeline (visibility=timeline), then drops photos
      // in any album: filed1 is in one (Mike 2026-12-11).
      if (req.url.startsWith('/api/timeline/buckets?')) {
        res.end(JSON.stringify([{ timeBucket: '2026-12-01', count: 3 }]));
        return;
      }
      if (req.url.startsWith('/api/timeline/bucket?')) {
        res.end(JSON.stringify({ id: ['abc1', 'filed1', 'abc2'] }));
        return;
      }
      if (req.url.startsWith('/api/albums?assetId=')) {
        const filed = req.url.endsWith('=filed1');
        res.end(
          JSON.stringify(filed ? [{ id: 'a9', albumName: 'Memes' }] : [])
        );
        return;
      }
      if (req.url === '/api/assets/abc1' || req.url === '/api/assets/abc2') {
        const id = req.url.slice('/api/assets/'.length);
        res.end(
          JSON.stringify({
            id,
            type: 'IMAGE',
            originalFileName: `${id}.heic`,
            originalMimeType: 'image/heic',
          })
        );
        return;
      }
      if (req.url === '/api/albums') {
        res.end(
          JSON.stringify([
            {
              id: 'a1',
              albumName: 'Trip',
              assetCount: 2,
              albumThumbnailAssetId: 'b2',
            },
          ])
        );
      } else if (req.url === '/api/search/smart') {
        let raw = '';
        req.on('data', d => (raw += d));
        await new Promise(r => req.on('end', r));
        seen.at(-1).body = JSON.parse(raw);
        res.end(
          JSON.stringify({
            assets: {
              items: [{ id: 'abc9', type: 'IMAGE', originalFileName: 'y.jpg' }],
              nextPage: null,
              nextCursor: seen.at(-1).body.filter ? 'cur2' : undefined,
            },
          })
        );
      } else if (req.url === '/api/search/metadata') {
        let raw = '';
        req.on('data', d => (raw += d));
        await new Promise(r => req.on('end', r));
        seen.at(-1).body = JSON.parse(raw);
        res.end(
          JSON.stringify({
            assets: {
              items: [
                {
                  id: 'abc1',
                  type: 'IMAGE',
                  originalFileName: 'x.heic',
                  originalMimeType: 'image/heic',
                },
              ],
              nextPage: (seen.at(-1).body.page ?? 1) < 2 ? '2' : null,
            },
          })
        );
      } else if (req.url.startsWith('/api/assets/abc1/')) {
        res.setHeader('content-type', 'image/jpeg');
        res.end(Buffer.from([0xff, 0xd8]));
      } else {
        res.writeHead(404).end();
      }
    });
    await new Promise(r => immich.listen(0, '127.0.0.1', r));
    const server = `http://127.0.0.1:${immich.address().port}`;
    try {
      const configure = apiKey =>
        http(port, {
          method: 'POST',
          path: `/${helper.token}/api/immich/config`,
          headers: json,
          body: { url: `${server}/api/`, apiKey },
        });
      const signIn = password =>
        http(port, {
          method: 'POST',
          path: `/${helper.token}/api/immich/config`,
          headers: json,
          body: { url: server, email: 'me@example.com', password },
        });
      const refused = await signIn('nope');
      assert.equal(JSON.parse(refused.text).error.code, 'BAD_LOGIN');
      const signedIn = await signIn('pw');
      assert.equal(signedIn.status, 200);
      assert.ok(seen.some(r => r.url === '/api/auth/logout'));
      const bad = await configure('wrong');
      assert.equal(bad.status, 400);
      assert.equal(JSON.parse(bad.text).error.code, 'BAD_KEY');
      const good = await configure('secret-key');
      assert.equal(good.status, 200);
      assert.deepEqual(JSON.parse(good.text), { connected: true, url: server });
      const status = await http(port, {
        path: `/${helper.token}/api/immich/status`,
      });
      assert.ok(!status.text.includes('secret-key'));
      const recent = await http(port, {
        path: `/${helper.token}/api/immich/recent?page=1`,
      });
      const { items, nextPage } = JSON.parse(recent.text);
      // Recent: timeline photos in no album only, in order (Mike 2026-12-11).
      assert.deepEqual(
        items.map(i => i.id),
        ['abc1', 'abc2']
      );
      assert.equal(items[0].fileName, 'abc1.heic');
      assert.equal(nextPage, null);
      assert.ok(
        seen.some(
          r =>
            r.url.startsWith('/api/timeline/buckets?') &&
            r.url.includes('visibility=timeline')
        )
      );
      await http(port, {
        path: `/${helper.token}/api/immich/recent?page=1&albumId=a1`,
      });
      const inAlbum = seen.findLast(r => r.url === '/api/search/metadata').body;
      assert.deepEqual(inAlbum.albumIds, ['a1']);
      assert.equal(inAlbum.isNotInAlbum, undefined);
      assert.equal(inAlbum.visibility, undefined);
      // Search (F78): plain, inside an album, and without left-out albums.
      const smart = async query => {
        const r = await http(port, {
          path: `/${helper.token}/api/immich/search?${query}`,
        });
        return {
          result: JSON.parse(r.text),
          body: seen.findLast(x => x.url === '/api/search/smart').body,
        };
      };
      const plain = await smart('q=dog&page=1');
      assert.deepEqual(plain.body.filter, { trashedAt: { eq: null } });
      assert.equal(plain.body.page, undefined);
      // Ranked (F79): caption or file name matches first, then smart order.
      assert.deepEqual(
        plain.result.items.map(i => i.id),
        ['abc1', 'abc9']
      );
      const captions = await smart('q=dog%20beach&page=1&mode=description');
      assert.equal(captions.result.nextPage, null);
      const firstPages = () =>
        seen.filter(r => r.url === '/api/search/metadata' && r.body.page === 1);
      // Every page of each word (two pages here).
      assert.equal(seen.at(-1).body.page, 2);
      const asked = firstPages()
        .slice(-2)
        .map(r => r.body.description);
      assert.deepEqual(asked, ['dog', 'beach']);
      // Immich takes plain strings there (F80): one request per word and field.
      const ranked = firstPages()
        .slice(-4, -2)
        .map(r => r.body);
      assert.deepEqual(
        ranked.map(b => [b.description, b.originalFileName, b.filter]),
        [
          ['dog', undefined, undefined],
          [undefined, 'dog', undefined],
        ]
      );
      const inside = await smart('q=dog&page=1&albumId=a1');
      assert.deepEqual(inside.body.filter.albumIds, { any: ['a1'] });
      assert.deepEqual(inside.body.filter.trashedAt, { eq: null });
      assert.equal(inside.body.page, undefined);
      const saved = await http(port, {
        method: 'POST',
        path: `/${helper.token}/api/immich/hiddenAlbums`,
        headers: json,
        body: { prefixes: [' Tri ', ''] },
      });
      assert.deepEqual(JSON.parse(saved.text), {
        albumIds: [],
        prefixes: ['Tri'],
      });
      const without = await smart('q=dog&page=1');
      assert.deepEqual(without.body.filter.albumIds, { none: ['a1'] });
      assert.equal(without.result.nextPage, 'cur2');
      const next = await smart('q=dog&cursor=cur2');
      assert.equal(next.body.cursor, 'cur2');
      const original = await http(port, {
        path: `/${helper.token}/api/immich/original?id=abc1&mimeType=image%2Fheic`,
      });
      assert.equal(original.status, 200);
      assert.equal(seen.at(-1).url, '/api/assets/abc1/thumbnail?size=preview');
      const bogus = await http(port, {
        path: `/${helper.token}/api/immich/original?id=..%2Fx`,
      });
      assert.equal(bogus.status, 404);
      await http(port, {
        method: 'POST',
        path: `/${helper.token}/api/immich/config`,
        headers: json,
        body: { url: '', apiKey: '' },
      });
      const off = await http(port, {
        path: `/${helper.token}/api/immich/status`,
      });
      assert.equal(JSON.parse(off.text).connected, false);
    } finally {
      immich.close();
    }
  });

  it("serves your own photo for someone over Signal's", async () => {
    const photo = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    const post = body =>
      http(port, {
        method: 'POST',
        path: `/${helper.token}/api/customPhoto?conversationId=${alice.id}`,
        headers: { 'content-type': 'application/octet-stream' },
        body,
      });
    const set = await post(photo);
    assert.equal(set.status, 200);
    const { versions } = JSON.parse(set.text);
    assert.ok(versions[alice.id]);
    const listed = await http(port, {
      path: `/${helper.token}/api/customPhotos`,
    });
    assert.deepEqual(JSON.parse(listed.text).versions, versions);
    const served = await http(port, {
      path: `/${helper.token}/api/avatar?conversationId=${alice.id}&v=custom-${versions[alice.id]}`,
    });
    assert.equal(served.status, 200);
    assert.equal(served.headers['content-type'], 'image/jpeg');
    assert.match(served.headers['cache-control'] ?? '', /immutable/);
    const removed = await post(Buffer.alloc(0));
    assert.deepEqual(JSON.parse(removed.text).versions, {});
    assert.equal((await post(Buffer.alloc(3 * 1024 * 1024))).status, 413);
  });

  it('keeps your own background for a chat (F72)', async () => {
    const photo = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 4, 5, 6]);
    const post = body =>
      http(port, {
        method: 'POST',
        path: `/${helper.token}/api/chatBackground?conversationId=${alice.id}`,
        headers: { 'content-type': 'application/octet-stream' },
        body,
      });
    const set = await post(photo);
    assert.equal(set.status, 200);
    const { versions } = JSON.parse(set.text);
    assert.ok(versions[alice.id]);
    const listed = await http(port, {
      path: `/${helper.token}/api/chatBackgrounds`,
    });
    assert.deepEqual(JSON.parse(listed.text).versions, versions);
    const served = await http(port, {
      path: `/${helper.token}/api/chatBackground?conversationId=${alice.id}&v=${versions[alice.id]}`,
    });
    assert.equal(served.status, 200);
    assert.equal(served.headers['content-type'], 'image/jpeg');
    assert.match(served.headers['cache-control'] ?? '', /immutable/);
    // Big pictures fit, unlike contact photos.
    assert.equal((await post(Buffer.alloc(3 * 1024 * 1024, 1))).status, 200);
    assert.equal((await post(Buffer.alloc(9 * 1024 * 1024))).status, 413);
    const removed = await post(Buffer.alloc(0));
    assert.deepEqual(JSON.parse(removed.text).versions, {});
    const gone = await http(port, {
      path: `/${helper.token}/api/chatBackground?conversationId=${alice.id}`,
    });
    assert.equal(gone.status, 404);
  });

  it('sends a contact card with the phone number, nothing private', async () => {
    const sent = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/sendContact`,
      headers: json,
      body: { conversationId: alice.id, contactConversationId: 'conv-bob' },
    });
    assert.equal(sent.status, 200);
    const send = bridge.calls.findLast(
      c => c.method === 'messages.sendContact'
    );
    assert.deepEqual(send.params, {
      conversationId: alice.id,
      contactConversationId: 'conv-bob',
      phone: true,
      nickname: false,
      note: false,
    });
  });

  it('passes formatting on sends and edits', async () => {
    const formatting = [{ start: 0, length: 2, style: 'bold' }];
    const sent = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/send`,
      headers: json,
      body: { conversationId: alice.id, body: 'hi there', formatting },
    });
    assert.equal(sent.status, 200);
    const send = bridge.calls.findLast(c => c.method === 'messages.sendText');
    assert.deepEqual(send.params.formatting, formatting);

    const edited = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/edit`,
      headers: json,
      body: { messageId: 'abc', body: 'hi again', formatting },
    });
    assert.equal(edited.status, 200);
    const edit = bridge.calls.findLast(c => c.method === 'messages.edit');
    assert.deepEqual(edit.params.formatting, formatting);
  });

  it('marks read', async () => {
    const res = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/markRead`,
      headers: json,
      body: { conversationId: alice.id, upToMessageId: 'abc' },
    });
    assert.equal(res.status, 200);
    const call = bridge.calls.findLast(c => c.method === 'messages.markRead');
    assert.deepEqual(call.params, {
      conversationId: alice.id,
      upToMessageId: 'abc',
    });
  });

  it('takes notifications only while the page is open, and relays events', async () => {
    assert.equal(bridge.notificationsHandled, false);
    const stream = openEvents(port, helper.token);
    await stream.opened;
    await waitFor(() => bridge.notificationsHandled === true);

    const incoming = makeMessage(alice.id, { body: 'are you there?' });
    bridge.emit('message.added', incoming);
    bridge.emit('conversation.updated', { ...alice, unreadCount: 3 });
    await waitFor(() => stream.events.some(e => e.type === 'message.added'));
    const added = stream.events.find(e => e.type === 'message.added');
    assert.equal(added.data.body, 'are you there?');

    await waitFor(() =>
      stream.events.some(e => e.type === 'conversation.updated')
    );
    const state = JSON.parse(
      (await http(port, { path: `/${helper.token}/api/state` })).text
    );
    assert.equal(
      state.conversations.find(c => c.id === alice.id).unreadCount,
      3
    );

    stream.close();
    await waitFor(() => bridge.notificationsHandled === false);
  });

  it('resubscribes and resyncs after events.dropped', async () => {
    const stream = openEvents(port, helper.token);
    await stream.opened;
    const before = bridge.calls.filter(
      c => c.method === 'events.subscribe'
    ).length;
    bridge.emit('events.dropped', {});
    await waitFor(() => stream.events.some(e => e.type === 'resync'));
    const after = bridge.calls.filter(
      c => c.method === 'events.subscribe'
    ).length;
    assert.equal(after, before + 1);
    stream.close();
  });
});

describe('backchannel helper before Signal is linked', () => {
  const dir = mkdtempSync(join(tmpdir(), 'srb-sock-'));
  const socketPath = bridgePath(dir);
  const port = 48_500 + Math.floor(Math.random() * 500);
  const bridge = new FakeBridge();
  let helper;

  before(async () => {
    bridge.linked = false;
    await bridge.listen(socketPath);
    helper = await startHelper({ socketPath, port });
  });

  after(async () => {
    await helper.stop();
    await bridge.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('waits for linking, then asks for approval', async () => {
    await waitFor(() => /bridge: unlinked/.test(helper.output()));
    assert.match(helper.output(), /waiting for Signal to be linked/);
    assert.doesNotMatch(helper.output(), /awaitingApproval/);
    const state = await http(port, { path: `/${helper.token}/api/state` });
    assert.equal(JSON.parse(state.text).state, 'unlinked');

    bridge.linked = true;
    await waitFor(() => /bridge: ready/.test(helper.output()), 15_000);
  });
});

describe('backchannel helper when the user says no', () => {
  const dir = mkdtempSync(join(tmpdir(), 'srb-sock-'));
  const socketPath = bridgePath(dir);
  const port = 48_500 + Math.floor(Math.random() * 500);
  const bridge = new FakeBridge();
  let helper;

  before(async () => {
    bridge.approval = 'deny';
    await bridge.listen(socketPath);
    helper = await startHelper({ socketPath, port });
  });

  after(async () => {
    await helper.stop();
    await bridge.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('stops asking, then asks again when the page says so', async () => {
    await waitFor(() => /bridge: denied/.test(helper.output()));
    const asked = () =>
      bridge.calls.filter(c => c.method === 'authorization.request').length;
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(asked(), 1);

    bridge.approval = 'approve';
    const res = await http(port, {
      method: 'POST',
      path: `/${helper.token}/api/retry`,
      headers: json,
      body: {},
    });
    assert.equal(res.status, 200);
    await waitFor(() => /bridge: ready/.test(helper.output()));
    assert.equal(asked(), 2);
  });
});

describe('backchannel helper behind a reverse proxy', () => {
  const dir = mkdtempSync(join(tmpdir(), 'srb-sock-'));
  const socketPath = bridgePath(dir);
  const port = 48_500 + Math.floor(Math.random() * 500);
  const bridge = new FakeBridge();
  const origin = 'https://sigdesktop.example';
  let helper;

  before(async () => {
    await bridge.listen(socketPath);
    helper = await startHelper({
      socketPath,
      port,
      extraArgs: ['--origin', origin],
    });
  });

  after(async () => {
    await helper.stop();
    await bridge.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('logs the proxy name but never the token', () => {
    assert.match(helper.output(), new RegExp(`serving ${origin}/ `));
    assert.ok(!helper.output().includes(helper.token));
  });

  it('accepts requests for the proxy name', async () => {
    const res = await http(port, {
      path: `/${helper.token}/api/state`,
      headers: {
        host: 'sigdesktop.example',
        origin,
        'sec-fetch-site': 'same-origin',
      },
    });
    assert.equal(res.status, 200);
  });

  it('still accepts loopback requests', async () => {
    const res = await http(port, { path: `/${helper.token}/api/state` });
    assert.equal(res.status, 200);
  });

  it('refuses the proxy name over plain http', async () => {
    const res = await http(port, {
      path: `/${helper.token}/api/state`,
      headers: {
        host: 'sigdesktop.example',
        origin: 'http://sigdesktop.example',
      },
    });
    assert.equal(res.status, 403);
  });

  it('refuses other names', async () => {
    const res = await http(port, {
      path: `/${helper.token}/api/state`,
      headers: { host: 'evil.example' },
    });
    assert.equal(res.status, 421);
  });
});

describe('contact photo refresh', () => {
  it('asks the phone once a day and remembers when', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bc-contacts-'));
    let calls = 0;
    const options = {
      sync: async () => {
        calls += 1;
        return { syncedAt: Date.now() };
      },
      ready: () => true,
      log: () => undefined,
    };
    const refresh = new ContactPhotoRefresh(dir, options);
    await refresh.daily();
    assert.equal(calls, 1);
    await refresh.daily();
    assert.equal(calls, 1);
    // A restart keeps the time.
    const again = new ContactPhotoRefresh(dir, options);
    await again.daily();
    assert.equal(calls, 1);
    assert.ok(again.lastAt > 0);
    // Not while Signal isn't ready.
    const offline = new ContactPhotoRefresh(join(dir, 'none'), {
      ...options,
      ready: () => false,
    });
    await offline.daily();
    assert.equal(calls, 1);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('reminders', () => {
  it('fires a due reminder once and remembers it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bc-rem-'));
    let now = 1_000_000;
    const due = [];
    const file = join(dir, 'reminders.json');
    const r = new Reminders(file, {
      onDue: item => due.push(item),
      now: () => now,
    });
    r.add({
      conversationId: 'c',
      messageId: 'm',
      at: now + 1000,
      preview: 'x',
    });
    r.start();
    assert.equal(due.length, 0);
    now += 2000;
    r.start();
    r.start();
    r.stop();
    assert.equal(due.length, 1);
    const again = new Reminders(file, {
      onDue: item => due.push(item),
      now: () => now,
    });
    again.start();
    again.stop();
    assert.equal(due.length, 1);
    assert.equal(again.list()[0].due, true);
  });
});

describe('auto-reply', () => {
  const direct = { id: 'c1', type: 'direct' };
  it('answers a fresh 1:1 message once per quiet period', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bc-ar-'));
    let now = 1_000_000_000;
    const sent = [];
    const ar = new AutoReply(join(dir, 'auto-reply.json'), {
      send: async (id, text) => sent.push([id, text]),
      now: () => now,
    });
    ar.set({ enabled: true, text: ' Away ', cooldownHours: 1 });
    const m = { direction: 'incoming', sentAt: now - 1000 };
    assert.equal(await ar.handle(m, direct), true);
    assert.equal(await ar.handle(m, direct), false);
    assert.equal(await ar.handle(m, { ...direct, type: 'group' }), false);
    assert.equal(
      await ar.handle({ ...m, direction: 'outgoing' }, { ...direct, id: 'c2' }),
      false
    );
    assert.equal(
      await ar.handle(
        { ...m, sentAt: now - 3_600_000 },
        { ...direct, id: 'c3' }
      ),
      false
    );
    now += 3_600_001;
    assert.equal(await ar.handle({ ...m, sentAt: now }, direct), true);
    assert.deepEqual(sent, [
      ['c1', `Away${AUTO_REPLY_MARKER}`],
      ['c1', `Away${AUTO_REPLY_MARKER}`],
    ]);
    // Another device's auto-reply (a sync transcript) counts as ours.
    ar.observe({
      direction: 'outgoing',
      conversationId: 'c4',
      body: `Phone away${AUTO_REPLY_MARKER}`,
      sentAt: now,
    });
    assert.equal(
      await ar.handle({ ...m, sentAt: now }, { ...direct, id: 'c4' }),
      false
    );
    // Someone else's auto-reply gets none back.
    assert.equal(
      await ar.handle(
        { ...m, sentAt: now, body: `Away${AUTO_REPLY_MARKER}` },
        { ...direct, id: 'c5' }
      ),
      false
    );
    // Kept across restarts.
    const again = new AutoReply(join(dir, 'auto-reply.json'), {
      send: async () => {},
      now: () => now,
    });
    assert.equal(again.get().enabled, true);
    assert.equal(await again.handle({ ...m, sentAt: now }, direct), false);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('Immich local time', () => {
  it('writes the instant in the owner time zone, winter and summer', () => {
    assert.equal(
      localIso(Date.UTC(2026, 10, 11, 21, 37, 38, 66), 'America/Los_Angeles'),
      '2026-11-11T13:37:38.066-08:00'
    );
    assert.equal(
      localIso(Date.UTC(2026, 6, 4, 3, 5, 9, 0), 'America/Los_Angeles'),
      '2026-07-03T20:05:09.000-07:00'
    );
    assert.equal(
      localIso(Date.UTC(2026, 0, 1), 'UTC'),
      '2026-01-01T00:00:00.000+00:00'
    );
  });

  it('sets the time after an upload, and survives a refused edit', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bc-im-'));
    writeFileSync(
      join(dir, 'immich.json'),
      JSON.stringify({ url: 'http://immich.test', apiKey: 'k' })
    );
    const calls = [];
    for (const editStatus of [200, 403]) {
      calls.length = 0;
      const im = new Immich(dir, async (url, init) => {
        calls.push([init.method, url, init.body]);
        if (init.method === 'PUT') {
          return new Response('{}', { status: editStatus });
        }
        return new Response(JSON.stringify({ id: 'a1', status: 'created' }), {
          status: 201,
        });
      });
      const made = await im.upload(Buffer.from('x'), {
        deviceAssetId: 'signal-m:0',
        fileName: 'Chat_2026-11-11_133738.jpg',
        contentType: 'image/jpeg',
        createdAt: Date.UTC(2026, 10, 11, 21, 37, 38, 66),
      });
      assert.equal(made.id, 'a1');
      assert.equal(calls[1][0], 'PUT');
      assert.equal(calls[1][1], 'http://immich.test/api/assets/a1');
      assert.match(calls[1][2], /2026-11-11T13:37:38\.066-08:00/);
    }
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('auto-save', () => {
  it('uploads ready photos once, only from chosen chats', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bc-as-'));
    const uploads = [];
    const immich = {
      status: () => ({ connected: true }),
      upload: async (bytes, meta) => uploads.push([bytes.toString(), meta]),
    };
    const bridge = {
      call: async (method, { offset }) => {
        assert.equal(method, 'attachments.read');
        const all = Buffer.from('photo');
        return {
          size: all.length,
          data: all.subarray(offset).toString('base64'),
        };
      },
    };
    const as = new AutoSave(join(dir, 'auto-save.json'), { bridge, immich });
    as.set({ all: false, chats: ['c1'] });
    const m = {
      id: 'm1',
      conversationId: 'c1',
      direction: 'incoming',
      sentAt: 0,
      attachments: [
        { contentType: 'image/jpeg', state: 'ready', fileName: 'a.jpg' },
        { contentType: 'application/pdf', state: 'ready' },
        { contentType: 'video/mp4', state: 'pending' },
      ],
    };
    await as.handle(m);
    await as.handle(m);
    await as.handle({ ...m, id: 'm2', conversationId: 'c2' });
    // A chat with disappearing messages is saved too.
    await as.handle({ ...m, id: 'm3' }, { disappearingSeconds: 3600 });
    assert.equal(uploads.length, 2);
    assert.equal(uploads[0][0], 'photo');
    assert.equal(uploads[0][1].deviceAssetId, 'signal-m1:0');
    // The file keeps the chat and the date, not "attachment".
    assert.match(uploads[0][1].fileName, /^Signal_\d{4}-\d\d-\d\d_\d{6}\.jpg$/);
    // "Every chat" skips archived and muted groups, unless picked.
    as.set({ all: true, chats: ['g2'] });
    const group = { type: 'group', archived: false, muted: false };
    await as.handle(
      { ...m, id: 'm4', conversationId: 'g1' },
      { ...group, muted: true }
    );
    await as.handle(
      { ...m, id: 'm5', conversationId: 'g1' },
      { ...group, archived: true }
    );
    await as.handle({ ...m, id: 'm6', conversationId: 'g1' }, group);
    await as.handle(
      { ...m, id: 'm7', conversationId: 'g2' },
      { ...group, muted: true }
    );
    assert.deepEqual(
      uploads.slice(2).map(u => u[1].deviceAssetId),
      ['signal-m6:0', 'signal-m7:0']
    );
    // A chat left out of "every chat" is never saved.
    as.set({ all: true, chats: ['g1'], skip: ['g1'] });
    assert.deepEqual(as.get().chats, []);
    await as.handle({ ...m, id: 'm8', conversationId: 'g1' }, group);
    assert.equal(uploads.length, 4);
    rmSync(dir, { recursive: true, force: true });
  });

  it('names saved files Chat_date.ext', () => {
    const t = Date.UTC(2026, 10, 11, 21, 43, 55); // 13:43:55 Pacific
    process.env.BACKCHANNEL_TZ = 'America/Los_Angeles';
    assert.equal(
      savedName('Tards Я Us', t, 0, { contentType: 'image/jpeg' }),
      'Tards-Я-Us_2026-11-11_134355.jpg'
    );
    assert.equal(
      savedName('Chris Cossin', t, 2, { contentType: 'video/quicktime' }),
      'Chris-Cossin_2026-11-11_134355-3.mov'
    );
    assert.equal(
      savedName('（_◉_）', t, 0, {
        contentType: 'image/png',
        fileName: 'x.PNG',
      }),
      'Signal_2026-11-11_134355.png'
    );
    assert.equal(savedName(null, t, 0, {}), 'Signal_2026-11-11_134355.bin');
  });
});

describe('voice-note transcripts', () => {
  it('transcribes a voice note once, through the speech server', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bc-tr-'));
    const seen = [];
    const server = createServer((req, res) => {
      let size = 0;
      req.on('data', d => (size += d.length));
      req.on('end', () => {
        seen.push({ method: req.method, url: req.url, size });
        res.setHeader('content-type', 'application/json');
        if (req.url === '/v1/audio/transcriptions') {
          res.end(JSON.stringify({ text: ' Hello there. ' }));
        } else {
          res.writeHead(201).end('{}');
        }
      });
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const audio = Buffer.from('fake-ogg-audio');
    const bridge = {
      call: async (method, { offset }) => {
        assert.equal(method, 'attachments.read');
        return {
          contentType: 'audio/ogg',
          size: audio.length,
          data: audio.subarray(offset).toString('base64'),
        };
      },
    };
    const told = [];
    const tr = new Transcriber(join(dir, 'transcripts.json'), {
      url: `http://127.0.0.1:${server.address().port}/`,
      model: 'Systran/faster-whisper-small',
      bridge,
      onText: item => told.push(item),
    });
    try {
      assert.equal(tr.enabled(), true);
      const voice = { isVoiceMessage: true, state: 'ready' };
      await tr.handle({ id: 'm1', attachments: [voice] });
      assert.equal(await tr.request('m1', 0), 'Hello there.');
      assert.deepEqual(told, [
        { messageId: 'm1', index: 0, text: 'Hello there.' },
      ]);
      assert.deepEqual(
        seen.map(s => s.url),
        ['/v1/models/Systran/faster-whisper-small', '/v1/audio/transcriptions']
      );
      // Kept across restarts; no second trip to the server.
      const again = new Transcriber(join(dir, 'transcripts.json'), {
        url: 'http://127.0.0.1:1',
        bridge,
      });
      assert.equal(await again.request('m1', 0), 'Hello there.');
      assert.equal(new Transcriber(null, { bridge }).enabled(), false);
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('group backgrounds (F71)', () => {
  const marker = '\u2063\u2061';
  const group = { id: 'g1', type: 'group' };
  const photo = { contentType: 'image/jpeg' };
  function bridgeWith(members) {
    return {
      async call(method) {
        assert.equal(method, 'conversations.getDetails');
        return { details: { members } };
      },
    };
  }
  it("takes only an admin's marker photo, and its removal", async () => {
    const changes = [];
    const bg = new GroupBackgrounds(null, {
      bridge: bridgeWith([
        { conversationId: 'admin', admin: true, me: false },
        { conversationId: 'pleb', admin: false, me: false },
      ]),
      onChange: all => changes.push(all),
    });
    const base = { conversationId: 'g1', direction: 'incoming', sentAt: 5 };
    await bg.handle(
      {
        ...base,
        id: 'x',
        authorConversationId: 'pleb',
        body: `New${marker}`,
        attachments: [photo],
      },
      group
    );
    assert.deepEqual(bg.all(), {});
    await bg.handle(
      {
        ...base,
        id: 'm1',
        authorConversationId: 'admin',
        body: `hi`,
        attachments: [photo],
      },
      group
    );
    assert.deepEqual(bg.all(), {});
    await bg.handle(
      {
        ...base,
        id: 'm2',
        authorConversationId: 'admin',
        body: `New${marker}`,
        attachments: [photo],
      },
      group
    );
    assert.equal(bg.all().g1.messageId, 'm2');
    await bg.handle(
      {
        ...base,
        id: 'm3',
        sentAt: 9,
        authorConversationId: 'admin',
        body: `Removed${marker}`,
        attachments: [],
      },
      group
    );
    assert.deepEqual(bg.all(), {});
    assert.equal(changes.length, 2);
  });
  it('ignores markers outside groups', async () => {
    const bg = new GroupBackgrounds(null, { bridge: bridgeWith([]) });
    await bg.handle(
      {
        id: 'm',
        conversationId: 'd',
        direction: 'outgoing',
        sentAt: 1,
        body: `x${marker}`,
        attachments: [photo],
      },
      { id: 'd', type: 'direct' }
    );
    assert.deepEqual(bg.all(), {});
  });
});

describe('chat background sync (F73)', () => {
  const key = 'aci:3fa85f64-5717-4562-b3fc-2c963f66afa6';
  const nts = { id: 'nts', type: 'direct', noteToSelf: true };
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3]);
  function setup() {
    const dir = mkdtempSync(join(tmpdir(), 'cbs-'));
    const calls = [];
    const bridge = {
      async call(method, params) {
        calls.push({ method, params });
        if (method === 'conversations.getSyncKeys') {
          return { keys: { c1: key } };
        }
        if (method === 'attachments.read') {
          return {
            size: jpeg.length,
            data: (params.offset === 0 ? jpeg : Buffer.alloc(0)).toString(
              'base64'
            ),
          };
        }
        if (method === 'messages.sendText') {
          return { message: { id: 'sent', sentAt: 500 } };
        }
        return {};
      },
    };
    const backgrounds = new CustomPhotos(join(dir, 'bg'));
    let changes = 0;
    const sync = new ChatBackgroundSync(join(dir, 'sync.json'), {
      bridge,
      backgrounds,
      upload: async () => 'up1',
      noteToSelfId: () => 'nts',
      onChange: () => {
        changes += 1;
      },
    });
    return { dir, calls, backgrounds, sync, changes: () => changes };
  }
  const marker = (sentAt, set, extra = {}) => ({
    id: `m${sentAt}`,
    conversationId: 'nts',
    direction: 'outgoing',
    sentAt,
    body: chatBackgroundBody(key),
    attachments: set ? [{ contentType: 'image/jpeg' }] : [],
    ...extra,
  });

  it('applies your own Note to Self markers, newest wins', async () => {
    const { dir, backgrounds, sync, changes } = setup();
    try {
      await sync.handle(marker(100, true), nts);
      assert.ok(backgrounds.get('c1'));
      assert.equal(changes(), 1);
      // Older, someone else's, or outside Note to Self: ignored.
      await sync.handle(marker(50, false), nts);
      await sync.handle(marker(200, false, { direction: 'incoming' }), nts);
      await sync.handle(marker(200, false), { id: 'c1', type: 'direct' });
      assert.ok(backgrounds.get('c1'));
      await sync.handle(marker(300, false), nts);
      assert.equal(backgrounds.get('c1'), null);
      assert.equal(changes(), 2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('tells your other devices, and ignores its own copy', async () => {
    const { dir, calls, backgrounds, sync, changes } = setup();
    try {
      await sync.publish('c1', jpeg);
      const send = calls.find(c => c.method === 'messages.sendText');
      assert.deepEqual(send.params, {
        conversationId: 'nts',
        body: `Chat background (Backchannel)\nbc-bg:${key}\u2063\u2060`,
        attachmentUploadIds: ['up1'],
      });
      await sync.handle(marker(500, true), nts);
      assert.equal(changes(), 0);
      assert.equal(backgrounds.get('c1'), null);
      await sync.publish('unknown', jpeg);
      assert.equal(
        calls.filter(c => c.method === 'messages.sendText').length,
        1
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Immich search words (F79)', () => {
  it('keeps words worth matching in captions', () => {
    assert.deepEqual(searchWords('Boobs feet cartoon'), [
      'boob',
      'feet',
      'cartoon',
    ]);
    assert.deepEqual(searchWords('a glass of wine, wine'), ['glass', 'wine']);
  });
});

describe('Side chats (F82)', () => {
  it("writes Android's side chat format", async () => {
    const { sideChatName, sideChatBody, parseSideChatRef } =
      await import('../sideChats.mjs');
    assert.equal(
      sideChatName('Family', 'Who is bringing the pie tonight?'),
      'Family: Who is bringing the'
    );
    assert.equal(sideChatName('Family', ''), 'Family: side chat');
    assert.ok(
      sideChatName('A very long group name here', 'x y z w').length <= 32
    );
    const body = sideChatBody({
      groupName: 'Family',
      author: 'Ann',
      text: 'Pie?\u2063\u2064',
      groupKey: 'group:abc+/=',
      sentAt: 1735000000000,
      aci: 'a-b',
    });
    assert.equal(
      body,
      'Side chat from Family\nAnn: "Pie?"\nbc-side:group:abc+/=:1735000000000:a-b\u2063\u2063'
    );
    assert.deepEqual(
      parseSideChatRef('bc-side:group:abc+/=:1735000000000:a-b'),
      { groupKey: 'group:abc+/=', sentAt: 1735000000000, aci: 'a-b' }
    );
    assert.equal(parseSideChatRef('bc-side:group:abc=:17:').aci, null);
    assert.equal(parseSideChatRef('nope'), null);
  });
});

describe('Scheduled forwards (F85)', () => {
  it('keeps a forward and sends it through send()', async () => {
    const { ScheduledMessages } = await import('../scheduled.mjs');
    const sent = [];
    const s = new ScheduledMessages(null, {
      send: async item => sent.push(item),
    });
    const item = s.add({
      conversationId: 'c1',
      sendAt: Date.now() - 1,
      body: '',
      files: [],
      forward: {
        messageId: 'm1',
        edit: { body: 'hi', attachmentIndexes: [0] },
        combine: ['m2'],
        preview: 'hello',
      },
    });
    assert.deepEqual(item.forward, {
      messageId: 'm1',
      edit: { body: 'hi', attachmentIndexes: [0] },
      combine: ['m2'],
      preview: 'hello',
    });
    assert.throws(() =>
      s.add({ conversationId: 'c1', sendAt: 1, body: '', files: [] })
    );
    await s.run();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].forward.messageId, 'm1');
    assert.equal(s.list().length, 0);
  });
});
