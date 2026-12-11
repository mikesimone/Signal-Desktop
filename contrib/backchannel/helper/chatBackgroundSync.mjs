// Copyright 2026 Mike Simone
// SPDX-License-Identifier: AGPL-3.0-only

// Your own chat backgrounds follow you between Backchannel apps (decision
// F73). Setting one sends a hidden message to Note to Self, which Signal
// syncs to every device of the account; Backchannel Android and Web apply
// it there. Format (shared with Android, MARKERS.md):
//
//   "Chat background set (Backchannel)\n#<key>" + U+2063 U+2060, with the
//   picture as its first image attachment; "Chat background removed
//   (Backchannel)\n#<key>" + marker, no attachment, removes it.
//
// <key> is conversations.getSyncKeys' key for the chat, the same on every
// device. The newest marker per key wins. The picture is copied into the
// helper's own chat-backgrounds folder (F72), so the message can go.

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { Readable } from 'node:stream';

export const CHAT_BACKGROUND_MARKER = '⁣⁠';
export const CHAT_BACKGROUND_SET_TEXT = 'Chat background set (Backchannel)';
export const CHAT_BACKGROUND_REMOVED_TEXT =
  'Chat background removed (Backchannel)';
const TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const CHUNK = 512 * 1024;
const KEYS_MAX_AGE_MS = 60_000;

export function isChatBackgroundMessage(message) {
  return Boolean(message?.body?.endsWith(CHAT_BACKGROUND_MARKER));
}

export function chatBackgroundBody(key, set) {
  return `${set ? CHAT_BACKGROUND_SET_TEXT : CHAT_BACKGROUND_REMOVED_TEXT}\n#${key}${CHAT_BACKGROUND_MARKER}`;
}

function keyOf(message) {
  const match = /#([0-9a-f]{32})⁣⁠$/.exec(message.body ?? '');
  return match ? match[1] : null;
}

export class ChatBackgroundSync {
  #file;
  #bridge;
  #backgrounds;
  #upload;
  #noteToSelfId;
  #onChange;
  #log;
  // key -> sentAt of the newest marker applied
  #applied = new Map();
  #keys = null;
  #keysAt = 0;

  constructor(
    file,
    { bridge, backgrounds, upload, noteToSelfId, onChange, log } = {}
  ) {
    this.#file = file;
    this.#bridge = bridge;
    this.#backgrounds = backgrounds;
    this.#upload = upload;
    this.#noteToSelfId = noteToSelfId ?? (() => null);
    this.#onChange = onChange ?? (() => {});
    this.#log = log ?? (() => {});
    if (file && existsSync(file)) {
      try {
        const data = JSON.parse(readFileSync(file, 'utf8'));
        for (const [key, sentAt] of Object.entries(data ?? {})) {
          if (/^[0-9a-f]{32}$/.test(key) && Number.isFinite(sentAt)) {
            this.#applied.set(key, sentAt);
          }
        }
      } catch {
        this.#applied.clear();
      }
    }
  }

  #save() {
    if (!this.#file) {
      return;
    }
    const tmp = `${this.#file}.tmp`;
    writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.#applied)), {
      mode: 0o600,
    });
    renameSync(tmp, this.#file);
  }

  // conversationId -> key; fetched again when older than a minute or when
  // a key is missing (a chat new since).
  async #keyMap(fresh = false) {
    if (fresh || !this.#keys || Date.now() - this.#keysAt > KEYS_MAX_AGE_MS) {
      const { keys } = await this.#bridge.call('conversations.getSyncKeys', {});
      this.#keys = new Map(Object.entries(keys ?? {}));
      this.#keysAt = Date.now();
    }
    return this.#keys;
  }

  async #conversationFor(key) {
    for (const fresh of [false, true]) {
      // oxlint-disable-next-line no-await-in-loop
      for (const [id, k] of await this.#keyMap(fresh)) {
        if (k === key) {
          return id;
        }
      }
    }
    return null;
  }

  async #readAttachment(messageId, index) {
    const chunks = [];
    let offset = 0;
    let size = Infinity;
    while (offset < size) {
      // oxlint-disable-next-line no-await-in-loop
      const chunk = await this.#bridge.call('attachments.read', {
        messageId,
        index,
        offset,
        length: CHUNK,
      });
      size = chunk.size;
      const bytes = Buffer.from(chunk.data, 'base64');
      if (bytes.length === 0) {
        break;
      }
      chunks.push(bytes);
      offset += bytes.length;
    }
    return Buffer.concat(chunks);
  }

  // Called for every new or changed message; only your own markers in Note
  // to Self count. A synced picture may not be downloaded yet: then this
  // asks Signal for it and tries again on the message's next update.
  async handle(message, conversation) {
    if (
      !isChatBackgroundMessage(message) ||
      !conversation?.noteToSelf ||
      message.direction !== 'outgoing'
    ) {
      return;
    }
    const key = keyOf(message);
    const sentAt = Number(message.sentAt) || 0;
    if (!key || (this.#applied.get(key) ?? -1) >= sentAt) {
      return;
    }
    const conversationId = await this.#conversationFor(key);
    if (!conversationId) {
      return;
    }
    const index = (message.attachments ?? []).findIndex(a =>
      TYPES.has(a?.contentType)
    );
    if (index >= 0) {
      let bytes;
      try {
        bytes = await this.#readAttachment(message.id, index);
      } catch {
        await this.#bridge
          .call('attachments.download', { messageId: message.id })
          .catch(() => {});
        return;
      }
      if (
        !this.#backgrounds.set(
          conversationId,
          message.attachments[index].contentType,
          bytes,
          sentAt
        )
      ) {
        this.#log('chat background: picture not kept (too big or empty)');
        return;
      }
    } else {
      this.#backgrounds.remove(conversationId);
    }
    this.#applied.set(key, sentAt);
    this.#save();
    this.#onChange();
  }

  // After you set (bytes) or removed (null) a background on this page:
  // tell your other devices.
  async publish(conversationId, bytes, contentType = 'image/jpeg') {
    const key = (await this.#keyMap()).get(conversationId);
    const noteToSelf = this.#noteToSelfId();
    if (!key || !noteToSelf) {
      return;
    }
    const attachmentUploadIds = [];
    if (bytes) {
      const uploadId = await this.#upload(Readable.from([bytes]), {
        size: bytes.length,
        contentType,
        fileName: 'background.jpg',
      });
      if (uploadId) {
        attachmentUploadIds.push(uploadId);
      }
    }
    const { message } = await this.#bridge.call('messages.sendText', {
      conversationId: noteToSelf,
      body: chatBackgroundBody(key, Boolean(bytes)),
      ...(attachmentUploadIds.length ? { attachmentUploadIds } : {}),
    });
    // Our own copy comes back as a new message; it changes nothing.
    if (message?.sentAt) {
      this.#applied.set(key, message.sentAt);
      this.#save();
    }
  }
}
