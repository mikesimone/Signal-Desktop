// Copyright 2026 Mike Simone
// SPDX-License-Identifier: AGPL-3.0-only

// Immich picker (decision F48), as Backchannel Android bc9: attach photos
// and videos from your own Immich server. The helper talks to Immich so the
// API key stays in its config folder (immich.json, mode 0600) and never
// reaches the browser, and so the browser needs no CORS from Immich.

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const PAGE_SIZE = 60;
const EXCLUDED_MAX_AGE = 5 * 60_000;
const TEXT_MATCH_SIZE = 1000;
const TEXT_MATCH_MAX = 5000;
const TEXT_CHECK_MAX = 150;
// Recent checks each timeline photo's albums: at most this many per page
// load, a few at a time.
const MAX_RECENT_CHECKS = 1000;
const CHECK_BATCH = 8;
// Types a browser and Signal show as they are; others (HEIC, RAW) go as
// Immich's JPEG preview, as on Android.
const SENDABLE_IMAGES = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
]);
const TIMEOUT_MS = 30_000;

export function extensionFor(contentType) {
  const sub = String(contentType ?? '').split('/')[1] ?? 'bin';
  return (
    { jpeg: 'jpg', quicktime: 'mov' }[sub] ?? sub.replace(/[^a-z0-9]/g, '')
  );
}

// "2026-11-11T13:37:38.066-08:00": the instant written in a time zone, which
// is what makes Immich show the local time (Signal sends no EXIF zone, so it
// would otherwise treat the send time as UTC). BACKCHANNEL_TZ, default Pacific.
export function localIso(
  ms,
  timeZone = process.env.BACKCHANNEL_TZ || 'America/Los_Angeles'
) {
  const at = new Date(ms);
  const zone = new Intl.DateTimeFormat('en-US', {
    timeZone,
    timeZoneName: 'longOffset',
  })
    .formatToParts(at)
    .find(p => p.type === 'timeZoneName')?.value;
  const offset = /GMT([+-]\d\d:\d\d)/.exec(zone ?? '')?.[1] ?? '+00:00';
  const sign = offset[0] === '-' ? -1 : 1;
  const [h, m] = offset.slice(1).split(':').map(Number);
  const shifted = new Date(ms + sign * (h * 60 + m) * 60_000);
  return `${shifted.toISOString().slice(0, 23)}${offset}`;
}

// What the key made at sign-in may do: browse, attach, and auto-save (F56).
const KEY_PERMISSIONS = [
  'asset.read',
  'asset.view',
  'asset.download',
  'asset.upload',
  'asset.update',
  'album.read',
];

// The address the user typed, without a trailing / or /api; null if it
// isn't http(s).
function normalizeUrl(url) {
  let base;
  try {
    base = new URL(url);
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(base.protocol)) {
    return null;
  }
  return base.origin + base.pathname.replace(/\/+$/, '').replace(/\/api$/, '');
}

export class Immich {
  #file;
  #config = null;
  #fetch;
  // Albums left out of the main search (decision F78), by id or by name
  // prefix (so new sub-albums follow); still listed, searchable once opened.
  #hiddenFile;
  #hidden = new Set();
  #prefixes = [];
  #excluded = null;
  #excludedAt = 0;

  constructor(dir, fetchImpl = globalThis.fetch) {
    this.#file = dir ? join(dir, 'immich.json') : null;
    this.#hiddenFile = dir ? join(dir, 'immich-hidden-albums.json') : null;
    this.#fetch = fetchImpl;
    if (this.#hiddenFile && existsSync(this.#hiddenFile)) {
      try {
        const saved = JSON.parse(readFileSync(this.#hiddenFile, 'utf8'));
        this.#hidden = new Set(
          (Array.isArray(saved?.albumIds) ? saved.albumIds : []).filter(
            isAssetId
          )
        );
        this.#prefixes = cleanPrefixes(saved?.prefixes);
      } catch {
        this.#hidden = new Set();
        this.#prefixes = [];
      }
    }
    if (this.#file && existsSync(this.#file)) {
      try {
        const parsed = JSON.parse(readFileSync(this.#file, 'utf8'));
        if (parsed?.url && parsed?.apiKey) {
          this.#config = { url: parsed.url, apiKey: parsed.apiKey };
        }
      } catch {
        this.#config = null;
      }
    }
  }

  // What the page may see: never the key.
  status() {
    return { connected: this.#config != null, url: this.#config?.url ?? null };
  }

  // Sign in with your Immich email and password (decision F58), as the
  // server's own login: the helper makes itself an API key with just what
  // Backchannel uses, signs the session out, and never keeps the password.
  async signIn(url, email, password) {
    const base = normalizeUrl(url);
    if (!base || !email || !password) {
      return { ok: false, code: 'INVALID_ARGUMENT' };
    }
    const post = async (path, body, token) => {
      let res;
      try {
        res = await this.#fetch(base + path, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(token ? { authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch {
        throw Object.assign(new Error('unreachable'), { code: 'UNREACHABLE' });
      }
      return res;
    };
    try {
      const login = await post('/api/auth/login', { email, password });
      if (login.status === 401 || login.status === 400) {
        return { ok: false, code: 'BAD_LOGIN' };
      }
      if (!login.ok) {
        return { ok: false, code: 'IMMICH_ERROR' };
      }
      const { accessToken } = await login.json();
      const made = await post(
        '/api/api-keys',
        { name: 'Backchannel', permissions: KEY_PERMISSIONS },
        accessToken
      );
      await post('/api/auth/logout', {}, accessToken).catch(() => {});
      if (!made.ok) {
        return { ok: false, code: 'IMMICH_ERROR' };
      }
      const { secret } = await made.json();
      return this.configure(base, secret);
    } catch (error) {
      return { ok: false, code: error.code ?? 'UNREACHABLE' };
    }
  }

  // Checks the server and key before saving them. Empty url disconnects.
  async configure(url, apiKey) {
    if (!this.#file) {
      return { ok: false, code: 'UNAVAILABLE' };
    }
    if (!url) {
      this.#config = null;
      this.#save();
      return { ok: true };
    }
    const base = normalizeUrl(url);
    if (!base || !apiKey) {
      return { ok: false, code: 'INVALID_ARGUMENT' };
    }
    const config = { url: base, apiKey: String(apiKey).trim() };
    try {
      await this.#json(config, 'GET', '/api/albums');
    } catch (error) {
      return { ok: false, code: error.code ?? 'UNREACHABLE' };
    }
    this.#config = config;
    this.#save();
    return { ok: true };
  }

  // Recent (Mike 2026-12-11): only timeline photos that are in no album, so
  // the first page isn't cluttered. An album shows all of its photos,
  // archived ones too.
  async recent(page = 1, albumId = null) {
    const body = { page, size: PAGE_SIZE, order: 'desc' };
    if (albumId) {
      body.albumIds = [albumId];
      return this.#assets(
        await this.#json(this.#config, 'POST', '/api/search/metadata', body)
      );
    }
    try {
      return await this.#timelineNotInAlbum(page);
    } catch (error) {
      // An Immich without the timeline API: metadata search, which at least
      // leaves out album photos (and archived ones where it honors that).
      if (error.status !== 400 && error.status !== 404) {
        throw error;
      }
      return this.#assets(
        await this.#json(this.#config, 'POST', '/api/search/metadata', {
          ...body,
          isNotInAlbum: true,
          isArchived: false,
        })
      );
    }
  }

  // The timeline API is what Immich's own Photos page uses, and it honors
  // visibility; metadata search ignores visibility=timeline (Immich 3.4), so
  // archived photos came through. The timeline API in turn ignores
  // isNotInAlbum, so each photo's albums are checked here: in ANY album you
  // can see means it stays off Recent.
  async #timelineNotInAlbum(page) {
    const query = 'visibility=timeline&order=desc';
    const buckets = await this.#json(
      this.#config,
      'GET',
      `/api/timeline/buckets?${query}`
    );
    const first = (page - 1) * PAGE_SIZE;
    // One more than the page, to know whether there is a next one.
    const wanted = first + PAGE_SIZE + 1;
    const kept = [];
    let checked = 0;
    for (const bucket of buckets) {
      if (kept.length >= wanted || checked >= MAX_RECENT_CHECKS) {
        break;
      }
      // oxlint-disable-next-line no-await-in-loop
      const column = await this.#json(
        this.#config,
        'GET',
        `/api/timeline/bucket?timeBucket=${encodeURIComponent(bucket.timeBucket)}&${query}`
      );
      const ids = (column.id ?? []).map(String);
      for (let i = 0; i < ids.length; i += CHECK_BATCH) {
        if (kept.length >= wanted || checked >= MAX_RECENT_CHECKS) {
          break;
        }
        const batch = ids.slice(i, i + CHECK_BATCH);
        checked += batch.length;
        // oxlint-disable-next-line no-await-in-loop
        const results = await Promise.all(batch.map(id => this.#unfiled(id)));
        kept.push(...results.filter(Boolean));
      }
    }
    return {
      items: kept.slice(first, first + PAGE_SIZE),
      nextPage: kept.length > first + PAGE_SIZE ? page + 1 : null,
    };
  }

  // The picker's item for a photo in no album, or null. Buckets carry no
  // name or type, so the asset is read too.
  async #unfiled(id) {
    const albums = await this.#json(
      this.#config,
      'GET',
      `/api/albums?assetId=${encodeURIComponent(id)}`
    );
    if (Array.isArray(albums) && albums.length > 0) {
      return null;
    }
    const a = await this.#json(this.#config, 'GET', `/api/assets/${id}`);
    return {
      id: String(a.id),
      type: a.type === 'VIDEO' ? 'video' : 'image',
      fileName: String(a.originalFileName ?? ''),
      mimeType: String(a.originalMimeType ?? ''),
    };
  }

  hiddenAlbums() {
    return { albumIds: [...this.#hidden], prefixes: [...this.#prefixes] };
  }

  setHiddenAlbums({ albumIds, prefixes } = {}) {
    if (albumIds !== undefined) {
      this.#hidden = new Set(
        (Array.isArray(albumIds) ? albumIds : []).filter(isAssetId)
      );
    }
    if (prefixes !== undefined) {
      this.#prefixes = cleanPrefixes(prefixes);
    }
    this.#excluded = null;
    if (this.#hiddenFile) {
      const tmp = `${this.#hiddenFile}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.hiddenAlbums()), { mode: 0o600 });
      renameSync(tmp, this.#hiddenFile);
    }
    return this.hiddenAlbums();
  }

  // Ids to leave out: the picked ones plus every album named with a
  // prefix, looked up again every few minutes.
  async #excludedIds() {
    if (this.#prefixes.length === 0) {
      return [...this.#hidden];
    }
    if (!this.#excluded || Date.now() - this.#excludedAt > EXCLUDED_MAX_AGE) {
      const ids = new Set(this.#hidden);
      for (const a of await this.albums()) {
        if (this.#prefixes.some(p => a.name.startsWith(p))) {
          ids.add(a.id);
        }
      }
      this.#excluded = [...ids];
      this.#excludedAt = Date.now();
    }
    return this.#excluded;
  }

  // Immich 3.2+ filter search; null when the server doesn't know filters.
  async #filtered(query, filter, cursor) {
    try {
      return this.#assets(
        await this.#json(this.#config, 'POST', '/api/search/smart', {
          query,
          size: PAGE_SIZE,
          filter: { ...filter, trashedAt: { eq: null } },
          ...(cursor ? { cursor } : {}),
        })
      );
    } catch (error) {
      if (error.status === 400) {
        return null;
      }
      throw error;
    }
  }

  // Smart search: in one album, or everywhere but the left-out albums.
  // page is a number, or the cursor a filter search gave as nextPage.
  async search(query, page = 1, albumId = null, mode = 'smart') {
    const cursor = typeof page === 'string' ? page : null;
    const number = cursor ? 1 : page;
    const legacy = extra =>
      this.#json(this.#config, 'POST', '/api/search/smart', {
        query,
        page: number,
        size: PAGE_SIZE,
        ...extra,
      });
    const excluded = albumId ? [] : await this.#excludedIds();
    let scope = {};
    if (albumId) {
      scope = { albumIds: { any: [albumId] } };
    } else if (excluded.length > 0) {
      scope = { albumIds: { none: excluded } };
    }
    if (mode !== 'smart') {
      return this.#textSearch(query, scope, mode);
    }
    const filtered = await this.#filtered(query, scope, cursor);
    if (filtered) {
      return cursor ? filtered : this.#ranked(query, scope, filtered);
    }
    if (albumId) {
      return this.#assets(await legacy({ albumIds: [albumId] }));
    }
    if (excluded.length === 0) {
      return this.#assets(await legacy({}));
    }
    // Older Immich: check each result's albums.
    const result = this.#assets(await legacy({}));
    return { ...result, items: await this.#notHidden(result.items, excluded) };
  }

  // The items in none of the hidden albums, by asking each one's albums.
  async #notHidden(items, excluded) {
    if (excluded.length === 0) {
      return items;
    }
    const hidden = new Set(excluded);
    const keep = await Promise.all(
      items.map(async item => {
        const albums = await this.#json(
          this.#config,
          'GET',
          `/api/albums?assetId=${encodeURIComponent(item.id)}`
        ).catch(() => []);
        return !(Array.isArray(albums) ? albums : []).some(a =>
          hidden.has(String(a.id))
        );
      })
    );
    return items.filter((_, i) => keep[i]);
  }

  // Smart search finds photos like the whole phrase, so with several words
  // a photo with all of them often sits far down (Mike 2026-12-23). The
  // first page puts first the photos whose caption or file name has every
  // word, then those with at least two, then smart search's own order.
  async #ranked(query, scope, smart) {
    const words = searchWords(query);
    if (words.length === 0) {
      return smart;
    }
    const hits = await this.#wordHits(words, scope, [
      'description',
      'originalFileName',
    ]).catch(() => []);
    const rank = new Map(smart.items.map((item, i) => [item.id, i]));
    const byRank = (a, b) =>
      (rank.get(a.item.id) ?? Infinity) - (rank.get(b.item.id) ?? Infinity);
    const need = Math.min(2, words.length);
    const top = hits
      .filter(h => h.count >= need)
      .sort((a, b) => b.count - a.count || byRank(a, b))
      .map(h => h.item);
    const shown = new Set(top.map(item => item.id));
    return {
      items: [...top, ...smart.items.filter(item => !shown.has(item.id))],
      nextPage: smart.nextPage,
    };
  }

  // Per word, the photos whose fields contain it, most words first, as
  // [{ item, count }]. Immich's metadata search takes only plain strings
  // here (its filter shape answers 400 for { like }, seen live on Six), so
  // one request per word and field, in the album if one is open; photos in
  // hidden albums are then dropped one by one (the best TEXT_CHECK_MAX).
  async #wordHits(words, scope, fields) {
    const album = scope.albumIds?.any;
    const lists = await Promise.all(
      words.map(async word => {
        const found = await Promise.all(
          fields.map(field =>
            this.#allPages({
              [field]: word,
              ...(album ? { albumIds: album } : {}),
            })
          )
        );
        return new Map(found.flat().map(item => [item.id, item]));
      })
    );
    const hits = new Map();
    for (const list of lists) {
      for (const item of list.values()) {
        const hit = hits.get(item.id) ?? { item, count: 0 };
        hit.count += 1;
        hits.set(item.id, hit);
      }
    }
    const sorted = [...hits.values()]
      .sort((a, b) => b.count - a.count)
      .slice(0, TEXT_CHECK_MAX);
    const kept = new Set(
      (
        await this.#notHidden(
          sorted.map(h => h.item),
          scope.albumIds?.none ?? []
        )
      ).map(item => item.id)
    );
    return sorted.filter(h => kept.has(h.item.id));
  }

  // Every page of a plain metadata search, up to TEXT_MATCH_MAX photos: a
  // common word ("feet": 1,255 on Mike's server) must not cut off the
  // photos that also have the rarer words.
  async #allPages(body) {
    const items = [];
    for (let page = 1; items.length < TEXT_MATCH_MAX; page += 1) {
      const result = this.#assets(
        await this.#json(this.#config, 'POST', '/api/search/metadata', {
          ...body,
          size: TEXT_MATCH_SIZE,
          page,
        })
      );
      items.push(...result.items);
      if (!result.nextPage || result.items.length === 0) {
        break;
      }
    }
    return items;
  }

  // Search by caption, file name or text in the picture (decision F80):
  // every word counts; photos with all of them first. One page.
  async #textSearch(query, scope, mode) {
    const words =
      mode === 'fileName'
        ? String(query).trim().split(/\s+/).filter(Boolean).slice(0, 6)
        : searchWords(query);
    if (words.length === 0) {
      return { items: [], nextPage: null };
    }
    const field =
      { fileName: 'originalFileName', ocr: 'ocr' }[mode] ?? 'description';
    const hits = await this.#wordHits(words, scope, [field]);
    return { items: hits.map(h => h.item), nextPage: null };
  }

  async albums() {
    const list = await this.#json(this.#config, 'GET', '/api/albums');
    return (Array.isArray(list) ? list : []).map(a => ({
      id: String(a.id),
      name: String(a.albumName ?? ''),
      count: Number(a.assetCount ?? 0),
      thumbnailId: a.albumThumbnailAssetId
        ? String(a.albumThumbnailAssetId)
        : null,
      // For sorting (decision F59): when it last changed, and its newest photo.
      updatedAt: Date.parse(a.updatedAt ?? '') || 0,
      newestAt: Date.parse(a.endDate ?? '') || 0,
    }));
  }

  thumbnail(id) {
    return this.#binary(
      `/api/assets/${encodeURIComponent(id)}/thumbnail?size=thumbnail`
    );
  }

  // The file to send: the original, or a JPEG preview for HEIC and RAW.
  async original(id, mimeType) {
    const asImage = String(mimeType ?? '').startsWith('image/');
    const path =
      asImage && !SENDABLE_IMAGES.has(mimeType)
        ? `/api/assets/${encodeURIComponent(id)}/thumbnail?size=preview`
        : `/api/assets/${encodeURIComponent(id)}/original`;
    return this.#binary(path);
  }

  // Auto-save (decision F56): adds a received photo or video to Immich.
  // deviceAssetId keeps Immich from taking the same file twice.
  async upload(bytes, { deviceAssetId, fileName, contentType, createdAt }) {
    if (!this.#config) {
      throw Object.assign(new Error('not connected'), {
        code: 'NOT_CONNECTED',
      });
    }
    const when = new Date(createdAt).toISOString();
    const form = new FormData();
    form.set('deviceAssetId', deviceAssetId);
    form.set('deviceId', 'backchannel');
    form.set('fileCreatedAt', when);
    form.set('fileModifiedAt', when);
    form.set(
      'assetData',
      new Blob([bytes], { type: contentType || 'application/octet-stream' }),
      fileName || `${deviceAssetId}.${extensionFor(contentType)}`
    );
    let res;
    try {
      res = await this.#fetch(`${this.#config.url}/api/assets`, {
        method: 'POST',
        headers: { 'x-api-key': this.#config.apiKey },
        body: form,
        signal: AbortSignal.timeout(5 * TIMEOUT_MS),
      });
    } catch {
      throw Object.assign(new Error('unreachable'), { code: 'UNREACHABLE' });
    }
    if (res.status === 401 || res.status === 403) {
      throw Object.assign(new Error('bad key'), { code: 'BAD_KEY' });
    }
    if (!res.ok) {
      throw Object.assign(new Error(`HTTP ${res.status}`), {
        code: 'IMMICH_ERROR',
      });
    }
    const made = await res.json().catch(() => ({}));
    // Best effort: show the time where Mike took it, not in UTC. A key that
    // may not edit assets just leaves the UTC time.
    if (made?.id && made.status !== 'duplicate') {
      await this.#fetch(`${this.#config.url}/api/assets/${made.id}`, {
        method: 'PUT',
        headers: {
          'x-api-key': this.#config.apiKey,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ dateTimeOriginal: localIso(createdAt) }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }).catch(() => {});
    }
    return made;
  }

  #assets(result) {
    const assets = result?.assets ?? {};
    return {
      items: (assets.items ?? []).map(a => ({
        id: String(a.id),
        type: a.type === 'VIDEO' ? 'video' : 'image',
        fileName: String(a.originalFileName ?? ''),
        mimeType: String(a.originalMimeType ?? ''),
      })),
      // Immich 3.2+'s filter searches page by cursor; older ones by number.
      nextPage: assets.nextCursor
        ? String(assets.nextCursor)
        : assets.nextPage
          ? Number(assets.nextPage)
          : null,
    };
  }

  async #request(config, method, path, body) {
    if (!config) {
      throw Object.assign(new Error('not connected'), {
        code: 'NOT_CONNECTED',
      });
    }
    let res;
    try {
      res = await this.#fetch(config.url + path, {
        method,
        headers: {
          'x-api-key': config.apiKey,
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw Object.assign(new Error('unreachable'), { code: 'UNREACHABLE' });
    }
    if (res.status === 401 || res.status === 403) {
      throw Object.assign(new Error('bad key'), { code: 'BAD_KEY' });
    }
    if (!res.ok) {
      throw Object.assign(new Error(`HTTP ${res.status}`), {
        code: 'IMMICH_ERROR',
        status: res.status,
      });
    }
    return res;
  }

  async #json(config, method, path, body) {
    const res = await this.#request(config, method, path, body);
    return res.json();
  }

  async #binary(path) {
    const res = await this.#request(this.#config, 'GET', path);
    return {
      contentType:
        res.headers.get('content-type') ?? 'application/octet-stream',
      bytes: Buffer.from(await res.arrayBuffer()),
    };
  }

  #save() {
    const tmp = `${this.#file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.#config ?? {}), { mode: 0o600 });
    renameSync(tmp, this.#file);
  }
}

function isAssetId(id) {
  return typeof id === 'string' && /^[0-9a-f-]{1,64}$/i.test(id);
}

function cleanPrefixes(list) {
  return (Array.isArray(list) ? list : [])
    .filter(p => typeof p === 'string')
    .map(p => p.trim().slice(0, 100))
    .filter(Boolean)
    .slice(0, 50);
}

// Words worth matching in captions: lowercase, three letters or more, a
// plural's "s" dropped ("boobs" also finds "boob"), at most six.
export function searchWords(query) {
  const words = String(query ?? '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(w => w.length >= 3)
    .map(w =>
      w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w
    );
  return [...new Set(words)].slice(0, 6);
}
