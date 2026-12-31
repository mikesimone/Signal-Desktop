// Copyright 2026 Mike Simone
// SPDX-License-Identifier: AGPL-3.0-only

// The Backchannel chat page. Talks only to the Backchannel helper that
// served it (same origin; the token is part of the page's own path).
// All text from Signal goes into the page through textContent, never HTML.

'use strict';

const $ = id => document.getElementById(id);

const conversations = new Map();
// conversationId -> AuthorDTO, from messages (group members usually have no
// listed conversation of their own).
const authors = new Map();
let capabilities = [];
// conversationId -> [{ authorConversationId, author }], from typing.changed.
const typingIn = new Map();
// The chat list shows archived chats instead (Signal's "Archived chats").
let showArchived = false;
let selectedId = null;
let messages = new Map();
let nextCursor = null;
// Set after jumping to an older message (a search result): the newest
// messages aren't loaded, and this pages toward them.
let newerCursor = null;
let loadingNewer = false;
// Signal's "N unread messages" line, placed when the chat is opened:
// { messageId, count }.
let unreadLine = null;
let unreadLineEl = null;
// While a chat is opening, before it's scrolled to where it opens.
let opening = false;
let bridgeState = 'offline';
let helperConnected = false;
let markReadInFlight = false;
// A mark-read was asked for while one was in flight: run again after.
let markReadAgain = false;
let replyTo = null;
// The open GIF picker's state (decision F54).
let gifPicker = null;
// "Reply privately" links for the open chat (decision F23): group message
// id -> link, and direct-chat reply id -> link.
let privateLinks = { byGroupMessage: new Map(), byReply: new Map() };
// The message being edited, if any.
let editing = null;
let preferredReactions = null;
const expiryTimers = new Map();

const AVATAR_COLORS = [
  'A100',
  'A110',
  'A120',
  'A130',
  'A140',
  'A150',
  'A160',
  'A170',
  'A180',
  'A190',
  'A200',
  'A210',
];

const BANNERS = {
  offline:
    "Can't reach Signal. Make sure Signal is running and Settings > " +
    'Privacy > Apps on this computer is on. Retrying…',
  unlinked: 'Link Signal to your phone first, then approve "Backchannel".',
  awaitingApproval: 'Approve "Backchannel" in the Signal window.',
  denied: 'Signal did not allow this app.',
  keyMismatch:
    "Signal's identity key changed since this app was approved. Delete " +
    'key.json in the Backchannel config folder and restart it to pair again.',
  loading: 'Loading chats…',
};

const SEND_ERRORS = {
  proxyTooLarge:
    'Not sent: the web server in front of the helper refused a file this big (HTTP 413). Raise its upload limit (nginx: client_max_body_size).',
  expired: 'This version of Signal has expired. Update Signal.',
  invalidConversation: "Signal can't send to this chat.",
  blocked: 'You blocked this chat. Unblock it in Signal to send.',
  leftGroup: "You're no longer in this group.",
  messageRequest: 'Accept the message request in Signal first.',
  unregistered: 'This person is no longer on Signal.',
  profileSharingRequired: 'Open this chat in Signal and accept it first.',
  pendingApproval: 'Your request to join this group is still pending.',
  announcementOnly: 'Only admins can send messages to this group.',
  terminated: 'This group is no longer active.',
  untrustedIdentity:
    "This person's safety number changed. Open the chat in Signal to review it.",
  tooLong: 'That message is too long.',
  attachmentTooLarge: 'That file is too large for Signal.',
  notForwardable: "Signal can't forward this message.",
  notDownloaded:
    'Signal is still downloading this message. Try again in a moment.',
  notFound: 'That chat is gone.',
  pollsNotSupported: "Signal doesn't send polls to 1:1 chats yet.",
  pollEnded: 'This poll has ended.',
};

const STATUS_TEXT = {
  sending: 'Sending…',
  paused: 'Paused: open Signal',
  failed: 'Not sent',
  partiallySent: 'Partly sent',
  sent: 'Sent',
  delivered: 'Delivered',
  read: 'Read',
  viewed: 'Viewed',
};

async function api(path, body) {
  const options =
    body === undefined
      ? {}
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        };
  const res = await fetch(path, options);
  const data = await res.json();
  if (!res.ok) {
    const error = new Error(data.error?.message ?? `HTTP ${res.status}`);
    error.code = data.error?.code;
    error.reason = data.error?.reason;
    throw error;
  }
  return data;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

// --- icons (built as DOM; the CSP allows no inline markup) ----------------

const SVG_NS = 'http://www.w3.org/2000/svg';
const ICONS = {
  speak:
    'M4 9.5h3.5L12 5.5v13l-4.5-4H4zM15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11',
  info: 'M12 21.5a9.5 9.5 0 1 1 0-19 9.5 9.5 0 0 1 0 19M12 11v6M12 7.5h.01',
  react:
    'M12 21.5a9.5 9.5 0 1 1 9.5-9.5M8.5 14.5s1.3 2 3.5 2 3.5-2 3.5-2M9 9.5h.01M15 9.5h.01M19 15v6M16 18h6',
  reply: 'M10 5 4 11l6 6M4 11h10a6 6 0 0 1 6 6v2',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  close: 'M6 6l12 12M18 6 6 18',
  copy: 'M9 9h10v12H9zM5 15V3h10',
  group:
    'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM2.5 20c.5-3.5 3.2-5.5 6.5-5.5s6 2 6.5 5.5M16 4.3a3.5 3.5 0 0 1 0 6.4M18 14.8c2 .7 3.2 2.5 3.5 5.2',
  note: 'M6 3h9l4 4v14H6zM9 12h7M9 16h7',
  play: 'M8 5v14l11-7z',
  edit: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6',
  eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  'person-remove':
    'M15 19c0-2.8-2.7-5-6-5s-6 2.2-6 5M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7M16 11h6',
  download: 'M12 4v11M7 10l5 5 5-5M5 20h14',
  filter: 'M4 7h16M7 12h10M10 17h4',
  attach:
    'M20 11.5 12.4 19a5 5 0 0 1-7-7l7.8-7.8a3.3 3.3 0 0 1 4.7 4.7l-7.8 7.8a1.7 1.7 0 0 1-2.4-2.4L15 6.9',
  forward: 'M14 5l6 6-6 6M20 11H10a6 6 0 0 0-6 6v2',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM16 16l4.5 4.5',
  zoom: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM16 16l4.5 4.5M11 8v6M8 11h6',
  zoomOut: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM16 16l4.5 4.5M8 11h6',
  file: 'M6 3h8l4 4v14H6zM14 3v4h4',
  poll: 'M5 20V11M12 20V4M19 20v-6',
  star: 'M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z',
  contact:
    'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4.5 20c.7-3.5 3.7-5.5 7.5-5.5s6.8 2 7.5 5.5',
  settings:
    'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z',
  back: 'M15 5l-7 7 7 7',
  next: 'M9 5l7 7-7 7',
  media: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9h.01',
  goto: 'M5 12h14M13 6l6 6-6 6',
  down: 'M12 5v14M5 12l7 7 7-7',
  bell: 'M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0',
  mic: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  timer: 'M12 21a8 8 0 1 0 0-16 8 8 0 0 0 0 16ZM12 9v4l2.5 2M10 2h4',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7v5l3 2',
  pin: 'M9 4h6l-1 6 4 3v2H6v-2l4-3zM12 15v6',
  unpin: 'M9 4h6l-1 6 4 3v2H6v-2l4-3zM12 15v6M4 4l16 16',
  unread: 'M4 6h11M4 12h9M4 18h11M19 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z',
  archive: 'M4 5h16v4H4zM5 9v10h14V9M10 13h4',
  block: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM5.6 5.6l12.8 12.8',
  sticker:
    'M20 12V8a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v8a4 4 0 0 0 4 4h4m8-8-8 8m8-8h-4a4 4 0 0 0-4 4v4',
  'cat-recent': 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7v5l3 2',
  'cat-smileys':
    'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM8.5 14s1.3 2 3.5 2 3.5-2 3.5-2M9 9.5h.01M15 9.5h.01',
  'cat-animals':
    'M7 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM17 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM12 20c-4 0-6-2.5-6-6s2.7-6 6-6 6 2.5 6 6-2 6-6 6Z',
  'cat-food':
    'M4 11h16M5 11a7 5 0 0 1 14 0M4 15h16M5 15v1a3 3 0 0 0 3 3h8a3 3 0 0 0 3-3v-1',
  'cat-activities':
    'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18',
  'cat-travel': 'M5 16v-5l2-5h10l2 5v5M3 16h18v2H3zM7 19v1M17 19v1M5 11h14',
  'cat-objects':
    'M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.4.4.5.9.5 1.4V16h6v-.7c0-.5.2-1 .5-1.4A6 6 0 0 0 12 3Z',
  'cat-symbols':
    'M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.5-7 10-7 10Z',
  'cat-flags': 'M5 21V4M5 4h11l-2 4 2 4H5',
};

function icon(name) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

// --- avatars -------------------------------------------------------------

function initials(title) {
  const words = title
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) {
    return '';
  }
  const first = [...words[0]][0] ?? '';
  const last = words.length > 1 ? ([...words.at(-1)][0] ?? '') : '';
  return (first + last).toUpperCase();
}

function colorFor(id, avatarColor) {
  if (AVATAR_COLORS.includes(avatarColor)) {
    return avatarColor;
  }
  let hash = 0;
  for (const ch of id) {
    hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  }
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
}

// conversationId -> version of the photo you set for them (decision F44).
let customPhotoVersions = {};

async function loadCustomPhotos() {
  try {
    const { versions } = await api('api/customPhotos');
    setCustomPhotos(versions);
  } catch {
    // Signal's photos still show.
  }
}

function setCustomPhotos(versions) {
  const before = JSON.stringify(customPhotoVersions);
  customPhotoVersions =
    versions && typeof versions === 'object' ? versions : {};
  if (JSON.stringify(customPhotoVersions) === before) {
    return;
  }
  messageCache.clear();
  renderConversations();
  renderTitle();
  if (selectedId) {
    renderChatHeader();
    renderMessages();
    refreshDetailsSoon(selectedId);
  }
}

// who: { title, avatarColor, avatarVersion }; kind: 'direct' | 'group' | 'me'
function avatar(id, who, size, kind = 'direct') {
  const box = el(
    'span',
    `avatar av-${size} ac-${colorFor(id, who.avatarColor)}`
  );
  const fallback = () => {
    if (kind === 'group') {
      box.append(icon('group'));
    } else if (kind === 'me') {
      box.append(icon('note'));
    } else {
      const text = initials(who.title);
      box.append(text ? el('span', 'initials', text) : icon('group'));
    }
  };
  fallback();
  // Your own photo for them beats Signal's (decision F44).
  const custom = customPhotoVersions[id];
  const version = custom ? `custom-${custom}` : who.avatarVersion;
  if (version) {
    // In the DOM from the start so lazy loading can see it; shown over the
    // initials once loaded.
    const img = el('img', 'photo');
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.addEventListener('load', () => img.classList.add('loaded'));
    img.addEventListener('error', () => img.remove());
    box.append(img);
    const params = new URLSearchParams({
      conversationId: id,
      v: version,
    });
    img.src = `api/avatar?${params}`;
  }
  return box;
}

function conversationAvatar(c, size) {
  return avatar(
    c.id,
    c,
    size,
    c.noteToSelf ? 'me' : c.type === 'group' ? 'group' : 'direct'
  );
}

// --- banner and title ------------------------------------------------------

function renderBanner() {
  const banner = $('banner');
  const action = $('banner-action');
  let text = null;
  if (!helperConnected) {
    // A restart (an update, a redeploy) takes a few seconds; only a long
    // outage means the helper is really down.
    const long =
      disconnectedSince !== null &&
      Date.now() - disconnectedSince > HELPER_DOWN_AFTER_MS;
    text = long
      ? "The Backchannel helper isn't running. Retrying…"
      : 'Connecting…';
  } else if (bridgeState !== 'ready') {
    text = BANNERS[bridgeState] ?? `Signal: ${bridgeState}`;
  }
  banner.hidden = text === null;
  $('banner-text').textContent = text ?? '';
  action.hidden = !(helperConnected && bridgeState === 'denied');
  action.textContent = 'Ask Signal again';
}

function unreadTotal() {
  let total = 0;
  for (const c of conversations.values()) {
    if (c.muted || c.archived) {
      continue;
    }
    total += c.unreadCount > 0 ? c.unreadCount : c.markedUnread ? 1 : 0;
  }
  return total;
}

// Rambox reads the unread badge from "(N)" at the start of the title.
function renderTitle() {
  const total = unreadTotal();
  document.title = total > 0 ? `(${total}) Backchannel` : 'Backchannel';
}

// --- conversation list -----------------------------------------------------

function displayTitle(c) {
  return c.noteToSelf ? 'Note to Self' : c.title;
}

// The chat list filters, as in Signal: a tab ('all' | 'direct' | 'group')
// and the unread filter button, which combine.
let listFilter = 'all';
let unreadOnly = false;
try {
  listFilter = localStorage.getItem('listFilter') ?? 'all';
  unreadOnly = localStorage.getItem('unreadOnly') === '1';
} catch {
  // Storage blocked; keep the defaults.
}

function isUnread(c) {
  return c.unreadCount > 0 || c.markedUnread;
}

const FILTERS = {
  all: () => true,
  direct: c => c.type === 'direct',
  group: c => c.type === 'group',
};

// Signal's chat folders (decision F34). Once you have folders of your own
// they are the tabs, in Signal's order, as in its chat list; until then the
// tabs are All, 1:1 and Groups.
let chatFolders = [];

// As Signal's isConversationInChatFolder. The open chat stays in an
// unread-only folder while you read it.
function inChatFolder(folder, c) {
  const included =
    (folder.includeAllIndividualChats && c.type === 'direct') ||
    (folder.includeAllGroupChats && c.type === 'group') ||
    folder.includedConversationIds.includes(c.id);
  return (
    included &&
    !(folder.showOnlyUnread && !isUnread(c) && c.id !== selectedId) &&
    !(!folder.showMutedChats && c.muted) &&
    !folder.excludedConversationIds.includes(c.id)
  );
}

// [{ key, label, test }]
function listTabs() {
  if (chatFolders.length > 0) {
    return chatFolders.map(folder => ({
      key: `folder:${folder.id}`,
      label: folder.all ? 'All chats' : folder.name,
      test: c => inChatFolder(folder, c),
    }));
  }
  return [
    { key: 'all', label: 'All chats', test: FILTERS.all },
    { key: 'direct', label: '1:1 chats', test: FILTERS.direct },
    { key: 'group', label: 'Groups', test: FILTERS.group },
  ];
}

function currentTab() {
  const tabs = listTabs();
  return tabs.find(t => t.key === listFilter) ?? tabs[0];
}

function keepConversation(c) {
  // The open chat stays listed while you read it, as in Signal.
  return (
    currentTab().test(c) && (!unreadOnly || isUnread(c) || c.id === selectedId)
  );
}

async function loadChatFolders() {
  const { folders } = await api('api/chatFolders');
  if (JSON.stringify(folders) !== JSON.stringify(chatFolders)) {
    chatFolders = folders;
    renderConversations();
  }
}

function sortedConversations() {
  const query = $('search').value.trim().toLowerCase();
  return [...conversations.values()]
    .filter(c =>
      query
        ? displayTitle(c).toLowerCase().includes(query) ||
          c.title.toLowerCase().includes(query)
        : c.archived === showArchived
    )
    .filter(keepConversation)
    .sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) ||
        (a.pinnedIndex ?? 0) - (b.pinnedIndex ?? 0) ||
        (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0)
    );
}

// Time format (Signal 8.42's 12-hour / 24-hour setting), for this page:
// 'system', 'h12' or 'h23', kept in localStorage. hc() adds it to any
// date format that shows the hour.
function timeFormat() {
  try {
    const value = localStorage.getItem('timeFormat');
    return value === 'h12' || value === 'h23' ? value : 'system';
  } catch {
    return 'system';
  }
}

function hc(options) {
  const cycle = timeFormat();
  return cycle === 'system' || !options.hour
    ? options
    : { ...options, hourCycle: cycle };
}

function setTimeFormat(value) {
  try {
    if (value === 'system') {
      localStorage.removeItem('timeFormat');
    } else {
      localStorage.setItem('timeFormat', value);
    }
  } catch {
    // Not kept; still applies until reload.
  }
  messageCache.clear();
  renderConversations();
  if (selectedId) {
    renderMessages();
  }
}

function shortTime(ms) {
  if (!ms) {
    return '';
  }
  const minutes = Math.floor((Date.now() - ms) / 60_000);
  if (minutes < 1) {
    return 'Now';
  }
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const d = new Date(ms);
  if (d.toDateString() === new Date().toDateString()) {
    return d.toLocaleTimeString([], hc({ hour: 'numeric', minute: '2-digit' }));
  }
  if (Date.now() - ms < 6 * 24 * 3600_000) {
    return d.toLocaleDateString([], { weekday: 'short' });
  }
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

// Rows are kept per conversation so photos are not reloaded on every update.
const rowCache = new Map();

function conversationRow(c) {
  const unread = c.unreadCount > 0 || c.markedUnread;
  const key = JSON.stringify([
    c.title,
    c.avatarVersion,
    c.avatarColor,
    c.unreadCount,
    c.markedUnread,
    c.muted,
    c.lastActivityAt,
    c.id === selectedId,
    shortTime(c.lastActivityAt),
    c.lastMessage,
    typingIn.has(c.id),
  ]);
  const cached = rowCache.get(c.id);
  if (cached && cached.key === key) {
    return cached.li;
  }
  const li = el('li');
  li.dataset.id = c.id;
  li.title = displayTitle(c);
  li.setAttribute('role', 'option');
  li.setAttribute('aria-selected', String(c.id === selectedId));
  li.className = [unread ? 'unread' : '', c.muted ? 'muted' : ''].join(' ');
  const text = el('span', 'row-text');
  const top = el('span', 'row-top');
  top.append(
    el('span', 'title', displayTitle(c)),
    el('span', 'time', shortTime(c.lastActivityAt))
  );
  const bottom = el('span', 'row-bottom');
  if (typingIn.has(c.id)) {
    // As Signal's list: the dots take the preview's place.
    bottom.append(typingDots());
  } else {
    bottom.append(el('span', 'preview', previewLine(c)));
  }
  if (c.lastMessage?.status && !typingIn.has(c.id)) {
    bottom.append(statusIcon(c.lastMessage.status));
  }
  text.append(top, bottom);
  li.append(conversationAvatar(c, 48), text);
  if (unread) {
    li.append(
      el('span', 'badge', c.unreadCount > 0 ? String(c.unreadCount) : '')
    );
  }
  li.addEventListener('click', () => selectConversation(c.id));
  // As Signal's chat list: right-click for the chat's menu.
  li.addEventListener('contextmenu', ev => {
    ev.preventDefault();
    ev.stopPropagation();
    openChatMenu(c.id, {
      left: ev.clientX,
      right: ev.clientX,
      top: ev.clientY,
      bottom: ev.clientY,
      width: 0,
      height: 0,
    });
  });
  rowCache.set(c.id, { key, li });
  return li;
}

// Signal's checkmarks: one circle sent, two delivered, two filled read.
function statusIcon(status) {
  const label = STATUS_TEXT[status] ?? status;
  const span = el('span', `status-icon st-${status}`);
  span.title = label;
  span.setAttribute('role', 'img');
  span.setAttribute('aria-label', label);
  return span;
}

// The second line of a chat list row, as Signal writes it.
function previewLine(c) {
  const last = c.lastMessage;
  if (!last) {
    return '';
  }
  if (last.deleted) {
    return 'This message was deleted';
  }
  let raw = last.text ?? '';
  // Backchannel's markers (F57, F71, F73, F82): background messages aren't
  // shown, others lose their marker and a side chat its bc-side line.
  if (/\u2063[\u2060\u2061]$/.test(raw) || /(^|\s)bc-bg:/.test(raw)) {
    return '';
  }
  raw = raw
    .replace(/\sbc-side:\S*(\u2063\u2063)?$/, '')
    .replace(/\u2063[\u2062-\u2064]$/, '');
  const text = raw.replace(/\s+/g, ' ');
  return last.author && c.type === 'group' ? `${last.author}: ${text}` : text;
}

const sectionHeads = {};
function sectionHead(label) {
  sectionHeads[label] ??= el('li', 'section-head', label);
  return sectionHeads[label];
}

function setListFilter(name, unread) {
  listFilter = name;
  unreadOnly = unread;
  try {
    localStorage.setItem('listFilter', name);
    localStorage.setItem('unreadOnly', unread ? '1' : '0');
  } catch {
    // Storage blocked; the filter still applies until reload.
  }
  // Search results follow the tab and the unread filter, as in Signal.
  if (currentSearch().query) {
    searchAnswer = null;
    scheduleSearch();
  }
  renderConversations();
}

// Tabs under the search box, with Signal's unread counts. The filter button
// beside the search box is the unread filter.
function renderFilters() {
  const unarchived = [...conversations.values()].filter(c => !c.archived);
  const current = currentTab();
  $('filters').replaceChildren(
    ...listTabs().map(({ key, label, test }) => {
      const count = unarchived.filter(c => test(c) && isUnread(c)).length;
      const tab = el('button', 'filter-tab');
      tab.type = 'button';
      tab.setAttribute('aria-pressed', String(current.key === key));
      tab.append(el('span', '', label));
      if (count > 0) {
        tab.append(el('span', 'filter-count', String(count)));
      }
      tab.addEventListener('click', () => setListFilter(key, unreadOnly));
      return tab;
    })
  );
  $('filter-unread').setAttribute('aria-pressed', String(unreadOnly));
}

function renderConversations() {
  renderFilters();
  const searching = $('search').value.trim() !== '';
  // Searching in one chat finds only its messages, as in Signal.
  const list = searching && searchScope ? [] : sortedConversations();
  const pinned = list.filter(c => c.pinned);
  const others = list.filter(c => !c.pinned);
  const rows = searching
    ? [
        ...(list.length > 0 ? [sectionHead('Chats')] : []),
        ...list.map(conversationRow),
        ...searchRows(list.length),
      ]
    : pinned.length === 0
      ? list.map(conversationRow)
      : [
          sectionHead('Pinned'),
          ...pinned.map(conversationRow),
          ...(others.length > 0 ? [sectionHead('Chats')] : []),
          ...others.map(conversationRow),
        ];
  if (rows.length === 0 && bridgeState === 'ready') {
    rows.push(
      el(
        'li',
        'list-empty',
        showArchived
          ? 'No archived chats'
          : unreadOnly
            ? 'No unread chats'
            : 'No chats'
      )
    );
  }
  if (showArchived) {
    rows.unshift(archivedHead());
  } else if (!searching) {
    const archived = [...conversations.values()].filter(c => c.archived);
    if (archived.length > 0) {
      rows.push(archivedLink(archived.length));
    }
  }
  // Pinned chats can be dragged into a new order (F66), not while searching.
  for (const c of list) {
    const row = rowCache.get(c.id)?.li;
    if (row) {
      row.draggable = Boolean(c.pinned) && !searching;
    }
  }
  $('conversations').replaceChildren(...rows);
}

// --- drag pinned chats into a new order (decision F66) -----------------------

// Mike, 2026-11-24. The order syncs to the phone like Signal's own pins.
let draggingPin = null;

function pinnedRowFrom(target) {
  const li = target?.closest?.('#conversations li[data-id]');
  return li && conversations.get(li.dataset.id)?.pinned ? li : null;
}

function clearPinDropMarks() {
  for (const li of document.querySelectorAll(
    '.pin-drop-before, .pin-drop-after'
  )) {
    li.classList.remove('pin-drop-before', 'pin-drop-after');
  }
}

$('conversations').addEventListener('dragstart', ev => {
  const li = pinnedRowFrom(ev.target);
  if (!li || !li.draggable) {
    return;
  }
  draggingPin = li.dataset.id;
  ev.dataTransfer.effectAllowed = 'move';
  ev.dataTransfer.setData(
    'text/plain',
    displayTitle(conversations.get(draggingPin))
  );
  li.classList.add('dragging');
});

$('conversations').addEventListener('dragover', ev => {
  const li = draggingPin && pinnedRowFrom(ev.target);
  if (!li) {
    return;
  }
  ev.preventDefault();
  ev.dataTransfer.dropEffect = 'move';
  const box = li.getBoundingClientRect();
  const after = ev.clientY > box.top + box.height / 2;
  clearPinDropMarks();
  if (li.dataset.id !== draggingPin) {
    li.classList.add(after ? 'pin-drop-after' : 'pin-drop-before');
  }
});

$('conversations').addEventListener('drop', ev => {
  const li = draggingPin && pinnedRowFrom(ev.target);
  if (!li) {
    return;
  }
  ev.preventDefault();
  const moving = draggingPin;
  const after = li.classList.contains('pin-drop-after');
  clearPinDropMarks();
  if (li.dataset.id === moving) {
    return;
  }
  const order = [...conversations.values()]
    .filter(c => c.pinned && c.id !== moving)
    .sort((a, b) => (a.pinnedIndex ?? 0) - (b.pinnedIndex ?? 0))
    .map(c => c.id);
  const index = order.indexOf(li.dataset.id) + (after ? 1 : 0);
  order.splice(index, 0, moving);
  // Shown at once; Signal's update follows.
  order.forEach((id, i) => {
    const c = conversations.get(id);
    if (c) {
      c.pinnedIndex = i;
    }
  });
  renderConversations();
  changeConversation(moving, { action: 'movePin', index });
});

$('conversations').addEventListener('dragend', () => {
  draggingPin = null;
  clearPinDropMarks();
  for (const li of document.querySelectorAll('#conversations li.dragging')) {
    li.classList.remove('dragging');
  }
});

// --- new chat and new group (Signal's compose button) -----------------------

// 'chat' | 'members' | 'info' while the dialog is open, or 'add' when
// adding members to a group from its details.
let composeStep = null;
// While adding members: { conversationId, exclude: Set of member ids }.
let addingTo = null;
// While picking a side chat's members (decision F82): the group message.
let sideChatFrom = null;
let composeContacts = [];
const groupMembers = new Map();
let groupPhoto = null;
let groupPhotoUrl = null;

function canCreateChats() {
  return capabilities.includes('conversations.create');
}

// What Signal's search finds people by: a username (name.01) or a number.
function looksFindable(query) {
  return (
    /^@?[a-z_][a-z0-9_]{2,31}\.\d{2,10}$/i.test(query) ||
    /^\+?[\d\s().-]{6,20}$/.test(query)
  );
}

function contactAsChat(contact) {
  return {
    id: contact.conversationId,
    type: 'direct',
    title: contact.title,
    avatarColor: contact.avatarColor,
    avatarVersion: contact.avatarVersion,
    noteToSelf: contact.noteToSelf,
  };
}

function matchesContact(contact, query) {
  const q = query.toLowerCase().replace(/^@/, '');
  return (
    !q ||
    contact.title.toLowerCase().includes(q) ||
    (contact.username ?? '').toLowerCase().includes(q) ||
    (contact.phoneNumber ?? '')
      .replace(/[^\d+]/g, '')
      .includes(q.replace(/[^\d+]/g, '') || '\u0000')
  );
}

async function openNewChat() {
  if (!capabilities.includes('contacts.read') || !canCreateChats()) {
    toast('Allow this page to start new chats in Signal to use this.');
    return;
  }
  groupMembers.clear();
  clearGroupPhoto();
  $('new-group-name').value = '';
  $('new-chat').hidden = false;
  await showComposeStep('chat');
}

function closeNewChat() {
  const returnTo = addingTo?.conversationId;
  composeStep = null;
  addingTo = null;
  sideChatFrom = null;
  $('new-chat').hidden = true;
  clearGroupPhoto();
  if (returnTo) {
    openDetails(returnTo);
  }
}

// Signal's "Add members" on a group's details page.
async function openAddMembers(c, d) {
  groupMembers.clear();
  addingTo = {
    conversationId: c.id,
    exclude: new Set([
      ...d.members.map(m => m.conversationId),
      ...d.invites.map(i => i.conversationId),
    ]),
  };
  closeDetails();
  $('new-chat').hidden = false;
  await showComposeStep('add');
}

// Side chats (decision F82), as Backchannel Android: a new group made
// from one group message, its author ticked first.
async function openSideChat(m) {
  if (!canCreateChats()) {
    toast('Allow this page to start new chats in Signal to use this.');
    return;
  }
  groupMembers.clear();
  addingTo = null;
  sideChatFrom = m;
  $('new-chat').hidden = false;
  await showComposeStep('side');
}

async function showComposeStep(step) {
  composeStep = step;
  const picking = step !== 'info';
  $('new-chat-title').textContent =
    step === 'chat'
      ? 'New chat'
      : step === 'members' || step === 'add'
        ? 'Add members'
        : step === 'side'
          ? 'Start side chat'
          : 'Name this group';
  $('new-chat-back').hidden = step === 'chat' || step === 'add';
  $('new-chat-pick').hidden = !picking;
  $('new-group-info').hidden = picking;
  $('new-chat-foot').hidden = step === 'chat';
  $('new-chat-next').textContent = step === 'info' ? 'Create' : 'Next';
  if (picking) {
    $('new-chat-search').value = '';
    $('new-chat-search').placeholder =
      step === 'chat' ? 'Name, username or number' : 'Search contacts';
    try {
      if (step === 'side') {
        const members = await loadMembers(sideChatFrom.conversationId);
        composeContacts = members.map(member => ({
          conversationId: member.conversationId,
          title: member.author.title,
          avatarColor: member.author.avatarColor,
          avatarVersion: member.author.avatarVersion,
          noteToSelf: false,
        }));
        const author = composeContacts.find(
          c => c.conversationId === sideChatFrom.authorConversationId
        );
        if (author) {
          groupMembers.set(author.conversationId, author);
        }
      } else {
        const { contacts } = await api(
          `api/contacts${step === 'chat' ? '' : '?forGroup=1'}`
        );
        composeContacts =
          step === 'add'
            ? contacts.filter(c => !addingTo.exclude.has(c.conversationId))
            : contacts;
      }
    } catch (error) {
      toast(`Couldn't load contacts (${error.code ?? error.message}).`);
      composeContacts = [];
    }
    renderComposeList();
    $('new-chat-search').focus();
  } else {
    renderGroupInfo();
    $('new-group-name').focus();
  }
}

function composeRow(chat, label, sub, onClick) {
  const li = el('li');
  li.append(conversationAvatar(chat, 36));
  const text = el('span', 'row-text');
  text.append(el('span', 'title', label));
  if (sub) {
    text.append(el('span', 'sub', sub));
  }
  li.append(text);
  li.addEventListener('click', onClick);
  return li;
}

function renderComposeList() {
  const query = $('new-chat-search').value.trim();
  const found = composeContacts.filter(c => matchesContact(c, query));
  const rows = [];
  if (composeStep === 'chat') {
    if (!query) {
      rows.push(
        composeRow(
          { id: 'new-group', type: 'group', title: 'New group' },
          'New group',
          null,
          () => showComposeStep('members')
        )
      );
    }
    if (query && looksFindable(query)) {
      rows.push(
        composeRow(
          { id: 'find', type: 'direct', title: query.replace(/^@/, '') },
          `Find ${query}`,
          'Look up this username or phone number in Signal',
          () => findAndOpen(query)
        )
      );
    }
    for (const contact of found) {
      rows.push(
        composeRow(
          contactAsChat(contact),
          contact.noteToSelf ? 'Note to Self' : contact.title,
          contact.about ?? contact.username ?? null,
          () => openContact(contact.conversationId)
        )
      );
    }
  } else {
    for (const contact of found) {
      const li = el('li');
      const box = el('input');
      box.type = 'checkbox';
      box.checked = groupMembers.has(contact.conversationId);
      li.append(
        box,
        conversationAvatar(contactAsChat(contact), 36),
        el('span', 'title', contact.title)
      );
      li.classList.toggle('checked', box.checked);
      li.addEventListener('click', e => {
        if (e.target !== box) {
          box.checked = !box.checked;
        }
        if (box.checked) {
          groupMembers.set(contact.conversationId, contact);
        } else {
          groupMembers.delete(contact.conversationId);
        }
        renderComposeList();
      });
      rows.push(li);
    }
  }
  if (rows.length === 0) {
    rows.push(el('li', 'list-empty', 'No contacts found'));
  }
  $('new-chat-list').replaceChildren(...rows);
  renderMemberChips();
}

function renderMemberChips() {
  const chips = $('new-chat-chips');
  const picking =
    composeStep === 'members' ||
    composeStep === 'add' ||
    composeStep === 'side';
  chips.hidden = !picking || groupMembers.size === 0;
  chips.replaceChildren(
    ...[...groupMembers.values()].map(contact => {
      const chip = el('button', 'chip');
      chip.type = 'button';
      chip.title = `Remove ${contact.title}`;
      chip.append(el('span', '', contact.title), icon('close'));
      chip.addEventListener('click', () => {
        groupMembers.delete(contact.conversationId);
        renderComposeList();
      });
      return chip;
    })
  );
  const count = groupMembers.size;
  $('new-chat-count').textContent = picking
    ? `${count} member${count === 1 ? '' : 's'}`
    : '';
  if (composeStep === 'members') {
    $('new-chat-next').textContent = count === 0 ? 'Skip' : 'Next';
    $('new-chat-next').disabled = false;
  } else if (composeStep === 'add') {
    $('new-chat-next').textContent = 'Add';
    $('new-chat-next').disabled = count === 0;
  } else if (composeStep === 'side') {
    $('new-chat-next').textContent = 'Start';
    $('new-chat-next').disabled = count === 0;
  }
}

function renderGroupInfo() {
  const timer = $('new-group-timer');
  if (timer.options.length === 0) {
    timer.append(
      ...TIMER_CHOICES.map(([seconds, label]) => {
        const option = el('option', '', label);
        option.value = String(seconds);
        return option;
      })
    );
  }
  const count = groupMembers.size;
  $('new-group-members').textContent =
    count === 0
      ? 'Just you, for now.'
      : `You and ${[...groupMembers.values()].map(c => c.title).join(', ')}`;
  renderGroupPhoto();
  updateGroupNext();
}

function groupNameLength() {
  return [...segmenter.segment($('new-group-name').value.trim())].length;
}

function updateGroupNext() {
  if (composeStep !== 'info') {
    return;
  }
  const length = groupNameLength();
  // Signal's limit for a group name.
  $('new-chat-next').disabled = length === 0 || length > 32;
  $('new-chat-count').textContent = length > 0 ? `${length}/32` : '';
}

function renderGroupPhoto() {
  const button = $('new-group-photo');
  if (groupPhotoUrl) {
    const img = el('img');
    img.src = groupPhotoUrl;
    img.alt = '';
    button.replaceChildren(img);
  } else {
    button.replaceChildren(icon('group'));
  }
}

function clearGroupPhoto() {
  if (groupPhotoUrl) {
    URL.revokeObjectURL(groupPhotoUrl);
  }
  groupPhoto = null;
  groupPhotoUrl = null;
}

// The chat becomes part of the list, then opens, as from Signal's composer.
async function showOpened(conversation) {
  conversations.set(conversation.id, conversation);
  closeNewChat();
  renderConversations();
  await selectConversation(conversation.id);
}

// Signal asks the phone for its contacts before a new chat opens (decision
// F37), which can take a few seconds.
async function withContactsNote(request) {
  const note = setTimeout(() => toast("Checking your phone's contacts…"), 1500);
  try {
    return await request;
  } finally {
    clearTimeout(note);
  }
}

async function openContact(conversationId) {
  if (conversations.has(conversationId)) {
    closeNewChat();
    await selectConversation(conversationId);
    return;
  }
  try {
    const { conversation } = await withContactsNote(
      api('api/open', { conversationId })
    );
    await showOpened(conversation);
  } catch (error) {
    toast(`Couldn't open the chat (${error.code ?? error.message}).`);
  }
}

async function findAndOpen(query) {
  try {
    const { conversation } = await withContactsNote(api('api/find', { query }));
    await showOpened(conversation);
  } catch (error) {
    toast(
      error.code === 'NOT_FOUND'
        ? `${query} isn't a Signal user.`
        : error.code === 'INVALID_ARGUMENT'
          ? 'Enter a username like name.01, or a phone number.'
          : `Couldn't look that up (${error.code ?? error.message}).`
    );
  }
}

async function composeNext() {
  if (composeStep === 'side') {
    if (groupMembers.size === 0 || !sideChatFrom) {
      return;
    }
    $('new-chat-next').disabled = true;
    try {
      const { conversation } = await api('api/sideChat', {
        conversationId: sideChatFrom.conversationId,
        messageId: sideChatFrom.id,
        memberIds: [...groupMembers.keys()],
      });
      closeNewChat();
      await showOpened(conversation);
    } catch (error) {
      toast(`Couldn't start the side chat (${error.code ?? error.message}).`);
      $('new-chat-next').disabled = false;
    }
    return;
  }
  if (composeStep === 'add') {
    if (groupMembers.size === 0) {
      return;
    }
    $('new-chat-next').disabled = true;
    const ok = await changeGroup(addingTo.conversationId, {
      action: 'addMembers',
      memberIds: [...groupMembers.keys()],
    });
    if (ok) {
      closeNewChat();
    } else {
      $('new-chat-next').disabled = false;
    }
    return;
  }
  if (composeStep === 'members') {
    await showComposeStep('info');
    return;
  }
  if (composeStep !== 'info' || $('new-chat-next').disabled) {
    return;
  }
  const group = {
    name: $('new-group-name').value.trim(),
    memberIds: [...groupMembers.keys()],
    disappearingSeconds: Number($('new-group-timer').value),
  };
  $('new-chat-next').disabled = true;
  try {
    const res = await fetch(
      `api/groups?${new URLSearchParams({ group: JSON.stringify(group) })}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: groupPhoto ?? new Blob([]),
      }
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) {
      throw Object.assign(new Error(`HTTP ${res.status}`), {
        code: data.error?.code,
      });
    }
    await showOpened(data.conversation);
  } catch (error) {
    toast(`Couldn't create the group (${error.code ?? error.message}).`);
    updateGroupNext();
  }
}

// --- message search (Signal's search box) -----------------------------------

// Searching in one chat (from its menu), or null for all chats.
let searchScope = null;
// The last answer: { query, scope, results } or { ..., error }.
let searchAnswer = null;
let searchTimer = null;
let searchSeq = 0;

function currentSearch() {
  return { query: $('search').value.trim(), scope: searchScope };
}

function scheduleSearch() {
  clearTimeout(searchTimer);
  const { query } = currentSearch();
  if (!query) {
    searchAnswer = null;
    return;
  }
  searchTimer = setTimeout(runSearch, 250);
}

async function runSearch() {
  const { query, scope } = currentSearch();
  if (!query) {
    return;
  }
  const seq = ++searchSeq;
  const params = new URLSearchParams({ q: query });
  if (scope) {
    params.set('conversationId', scope);
  }
  const unread = unreadOnly && !scope;
  if (unread) {
    params.set('unread', '1');
  }
  let answer;
  try {
    const { results } = await api(`api/search?${params}`);
    answer = { query, scope, unread, results };
  } catch (error) {
    answer = { query, scope, unread, results: [], error };
  }
  if (seq === searchSeq) {
    searchAnswer = answer;
    renderConversations();
  }
}

function searchRows(chatCount) {
  const { query, scope } = currentSearch();
  const answer =
    searchAnswer?.query === query &&
    searchAnswer.scope === scope &&
    searchAnswer.unread === (unreadOnly && !scope)
      ? searchAnswer
      : null;
  if (!answer) {
    return [sectionHead('Messages'), el('li', 'list-empty', 'Searching…')];
  }
  if (answer.error) {
    return [
      sectionHead('Messages'),
      el(
        'li',
        'list-empty',
        `Couldn't search (${answer.error.code ?? answer.error.message}).`
      ),
    ];
  }
  // Across chats, only the chats on the current tab (decision F34).
  const tab = currentTab();
  const results = scope
    ? answer.results
    : answer.results.filter(r => {
        const c = conversations.get(r.message.conversationId);
        return !c || tab.test(c);
      });
  if (results.length === 0) {
    return chatCount > 0
      ? []
      : [
          el(
            'li',
            'list-empty',
            answer.unread
              ? `No unread results for "${query}"`
              : `No results for "${query}"`
          ),
        ];
  }
  return [sectionHead('Messages'), ...results.map(searchResultRow)];
}

// The snippet as Signal shows it: the matched part of the body, with the
// message's own mentions and styles and the matched words in bold.
function renderSnippet(result) {
  const { message, snippet, highlights } = result;
  const body = message.body ?? '';
  const start = snippet?.start ?? 0;
  const end = snippet ? start + snippet.length : body.length;
  const shift = ranges =>
    (ranges ?? []).flatMap(r => {
      const from = Math.max(start, r.start);
      const to = Math.min(end, r.start + r.length);
      return to > from
        ? [{ ...r, start: from - start, length: to - from }]
        : [];
    });
  const part = renderBody({
    body: body.slice(start, end),
    mentions: shift(message.mentions),
    formatting: [
      ...shift(message.formatting),
      ...shift(highlights.map(r => ({ ...r, style: 'highlight' }))),
    ],
  });
  part.classList.add('snippet');
  if (start > 0) {
    part.prepend('…');
  }
  if (end < body.length) {
    part.append('…');
  }
  return part;
}

function searchResultRow(result) {
  const m = result.message;
  const c = conversations.get(m.conversationId);
  const li = el('li', 'search-result');
  li.setAttribute('role', 'option');
  const from =
    m.direction === 'outgoing'
      ? 'You'
      : (m.author?.title ?? nameOf(m.authorConversationId));
  const where = c ? displayTitle(c) : 'Unknown chat';
  const title =
    c?.type === 'group'
      ? `${from} in ${where}`
      : m.direction === 'outgoing' && !c?.noteToSelf
        ? `You to ${where}`
        : where;
  const text = el('span', 'row-text');
  const top = el('span', 'row-top');
  top.append(
    el('span', 'title', title),
    el('span', 'time', shortTime(m.sentAt))
  );
  text.append(top, renderSnippet(result));
  li.title = title;
  li.append(c ? conversationAvatar(c, 48) : el('span', 'avatar'), text);
  li.addEventListener('click', () => jumpToMessage(m));
  return li;
}

function renderSearchScope() {
  const box = $('search-scope');
  const c = searchScope ? conversations.get(searchScope) : null;
  box.hidden = !c;
  $('search').placeholder = c ? 'Search messages in this chat' : 'Search';
  if (!c) {
    box.replaceChildren();
    return;
  }
  const close = el('button', 'icon-button');
  close.type = 'button';
  close.title = 'Search all chats';
  close.setAttribute('aria-label', 'Search all chats');
  close.append(icon('close'));
  close.addEventListener('click', () => endChatSearch());
  box.replaceChildren(el('span', '', `In ${displayTitle(c)}`), close);
}

// As Signal's "Search in chat".
function startChatSearch(conversationId) {
  searchScope = conversationId;
  $('search').value = '';
  searchAnswer = null;
  renderSearchScope();
  document.querySelector('.sidebar').classList.add('expanded');
  $('search').focus();
  renderConversations();
}

function endChatSearch() {
  searchScope = null;
  renderSearchScope();
  scheduleSearch();
  renderConversations();
}

// Opens a search result's chat at that message, loading the messages
// around it, as Signal does.
async function jumpToMessage(target) {
  collapseSidebar();
  if (selectedId !== target.conversationId) {
    await selectConversation(target.conversationId);
  }
  if (selectedId !== target.conversationId) {
    return;
  }
  if (!messages.has(target.id)) {
    const conversationId = selectedId;
    const older = new URLSearchParams({ conversationId, cursor: target.id });
    const newer = new URLSearchParams({
      conversationId,
      cursor: target.id,
      newer: '1',
    });
    let pages;
    try {
      pages = await Promise.all([
        api(`api/messages?${older}`),
        api(`api/messages?${newer}`),
      ]);
    } catch (error) {
      toast(`Couldn't load messages (${error.code ?? error.message}).`);
      return;
    }
    if (conversationId !== selectedId) {
      return;
    }
    messages = new Map();
    clearExpiryTimers();
    putMessage(target);
    for (const m of [...pages[0].messages, ...pages[1].messages]) {
      putMessage(m);
    }
    nextCursor = pages[0].nextCursor;
    newerCursor = pages[1].nextCursor;
    renderMessages({ keepBottom: false });
  }
  flashMessage(target.id);
  maybeMarkRead();
}

// Back to the newest messages after a jump, as Signal's scroll-down button.
async function showLatest() {
  const conversationId = selectedId;
  messages = new Map();
  clearExpiryTimers();
  nextCursor = null;
  newerCursor = null;
  try {
    await loadMessages();
  } catch (error) {
    toast(`Couldn't load messages (${error.code ?? error.message}).`);
    return;
  }
  if (conversationId === selectedId) {
    $('messages').scrollTop = $('messages').scrollHeight;
    maybeMarkRead();
  }
}

// --- messages --------------------------------------------------------------

function authorOf(conversationId) {
  if (!conversationId) {
    return null;
  }
  const c = conversations.get(conversationId);
  return authors.get(conversationId) ?? c ?? null;
}

function nameOf(conversationId) {
  return authorOf(conversationId)?.title ?? 'Someone';
}

function rememberAuthors(m) {
  if (m.authorConversationId && m.author) {
    authors.set(m.authorConversationId, m.author);
  }
  if (m.quote?.authorConversationId && m.quote.author) {
    authors.set(m.quote.authorConversationId, m.quote.author);
  }
}

function describeAttachments(attachments) {
  return attachments.map(a => {
    const type = a.contentType.split('/')[0];
    const label =
      type === 'image'
        ? 'Photo'
        : type === 'video'
          ? 'Video'
          : type === 'audio'
            ? 'Audio'
            : 'File';
    return a.fileName ? `${label}: ${a.fileName}` : label;
  });
}

// Plain-text summary for notifications and quotes.
// Message text with each @mention written out; Signal keeps a placeholder
// character where a mention goes.
function withMentions(text, mentions = []) {
  let out = text;
  for (const r of [...mentions].sort((a, b) => b.start - a.start)) {
    out = `${out.slice(0, r.start)}@${r.title ?? 'Someone'}${out.slice(r.start + r.length)}`;
  }
  return out;
}

function summarize(m) {
  switch (m.kind) {
    case 'text': {
      if (m.body) {
        return withMentions(m.body, m.mentions);
      }
      return describeAttachments(m.attachments).join(', ') || 'Message';
    }
    case 'sticker':
      return 'Sticker';
    case 'poll':
      return `Poll: ${m.poll?.question ?? ''}`;
    case 'contact':
      return `Contact: ${m.contact?.name ?? 'Contact'}`;
    case 'viewOnce':
      return 'View-once media';
    case 'deleted':
      return 'This message was deleted';
    default:
      return 'Open Signal to see this message';
  }
}

function formatTime(ms) {
  const d = new Date(ms);
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay
    ? d.toLocaleTimeString([], hc({ hour: 'numeric', minute: '2-digit' }))
    : d.toLocaleString(
        [],
        hc({
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
        })
      );
}

// Signal shows short emoji-only messages large and without a bubble.
const segmenter = new Intl.Segmenter();
function isJumbo(body) {
  if (
    !body ||
    body.length > 40 ||
    !/^[\p{Extended_Pictographic}\p{Emoji_Component}‍️\s]+$/u.test(body)
  ) {
    return false;
  }
  const graphemes = [...segmenter.segment(body.trim())].filter(
    s => s.segment.trim() !== ''
  );
  return (
    graphemes.length > 0 &&
    graphemes.length <= 3 &&
    graphemes.every(s => /\p{Extended_Pictographic}/u.test(s.segment))
  );
}

function nameLine(name, author, className) {
  const line = el('span', className);
  if (author?.nameColor) {
    line.classList.add(`nc-${author.nameColor}`);
  }
  line.append(el('span', 'name', name));
  if (author?.label) {
    const pill = el('span', 'pill');
    if (author.label.emoji) {
      pill.append(el('span', 'pill-emoji', author.label.emoji));
    }
    pill.append(el('span', 'pill-text', author.label.text));
    line.append(pill);
  }
  return line;
}

// As Signal: a click on a reply's quote scrolls to the original, loading
// older messages until it's there, and highlights it briefly.
const MAX_QUOTE_PAGES = 50;
let quoteJump = 0;

function findQuoted(quote) {
  return sortedMessages().find(
    m =>
      m.sentAt === quote.sentAt &&
      (quote.authorConversationId === null ||
        m.authorConversationId === quote.authorConversationId)
  );
}

async function openSideChatOriginal(ref) {
  let where;
  try {
    where = await api(`api/sideChat/original?${new URLSearchParams({ ref })}`);
  } catch {
    toast("The original group isn't in your chats.");
    return;
  }
  if (where.messageId) {
    await jumpToMessage({
      conversationId: where.conversationId,
      id: where.messageId,
    });
  } else {
    await selectConversation(where.conversationId);
    toast('The original message is no longer there.');
  }
}

async function jumpToQuote(quote, m) {
  const conversationId = selectedId;
  const jump = ++quoteJump;
  let found = findQuoted(quote);
  // A reply that quotes a message from another chat ("Reply privately"):
  // Signal knows where it is.
  if (!found && m && conversations.get(conversationId)?.type === 'direct') {
    try {
      const where = await api(
        `api/locateQuote?${new URLSearchParams({ messageId: m.id })}`
      );
      if (jump !== quoteJump || conversationId !== selectedId) {
        return;
      }
      if (where.conversationId !== conversationId) {
        await jumpToMessage({
          conversationId: where.conversationId,
          id: where.messageId,
        });
        return;
      }
    } catch {
      // Not found anywhere Signal can say; look further back here.
    }
  }
  for (let page = 0; !found && nextCursor && page < MAX_QUOTE_PAGES; page++) {
    try {
      // oxlint-disable-next-line no-await-in-loop
      await loadMessages({ older: true });
    } catch (error) {
      toast(`Couldn't load older messages (${error.code ?? error.message}).`);
      return;
    }
    if (conversationId !== selectedId || jump !== quoteJump) {
      return;
    }
    found = findQuoted(quote);
  }
  if (!found || !flashMessage(found.id)) {
    toast('Original message not found.');
  }
}

// Scrolls a loaded message into view and highlights it briefly.
function flashMessage(messageId) {
  const li = $('message-list').querySelector(
    `[data-id="${CSS.escape(messageId)}"]`
  );
  if (!li) {
    return false;
  }
  li.scrollIntoView({ block: 'center', behavior: 'smooth' });
  li.classList.remove('flash');
  // Restart the animation when the same message is picked twice.
  void li.offsetWidth;
  li.classList.add('flash');
  setTimeout(() => li.classList.remove('flash'), 1600);
  return true;
}

// As Signal's quote names an attachment it has no text for.
function quoteLabel(a) {
  const type = a.contentType.split('/')[0];
  if (type === 'audio') {
    return a.isVoiceMessage ? 'Voice message' : 'Audio';
  }
  if (type === 'image') {
    return a.isGif || a.contentType === 'image/gif' ? 'GIF' : 'Photo';
  }
  if (type === 'video') {
    return 'Video';
  }
  return a.fileName ?? 'File';
}

const QUOTE_THUMB_PX = 48;

// The small square picture on the right of a quote, like Signal's.
function addQuoteThumb(box, src) {
  const img = el('img', 'quote-thumb');
  img.alt = '';
  img.loading = 'lazy';
  img.src = src;
  img.addEventListener('error', () => {
    img.remove();
    box.classList.remove('has-thumb');
  });
  box.classList.add('has-thumb');
  box.append(img);
}

function renderQuote(quote, m) {
  const box = el('span', 'quote');
  const link = m ? privateLinks.byReply.get(m.id) : undefined;
  if (link) {
    box.classList.add('jumps');
    box.title = 'Go to the group message';
    box.addEventListener('click', ev => {
      ev.stopPropagation();
      jumpToMessage({
        conversationId: link.groupConversationId,
        id: link.groupMessageId,
      });
    });
  } else if (quote.sentAt !== null) {
    box.classList.add('jumps');
    box.title = 'Go to message';
    box.addEventListener('click', ev => {
      ev.stopPropagation();
      jumpToQuote(quote, m);
    });
  }
  const author = quote.author ?? authorOf(quote.authorConversationId);
  if (author?.nameColor) {
    box.classList.add(`nc-${author.nameColor}`);
  }
  const a = quote.attachment;
  let text;
  if (quote.text) {
    // Mentions as names and the quoted styles, as in the message itself.
    text = renderBody({
      kind: 'quote',
      body: quote.text,
      mentions: quote.mentions ?? [],
      formatting: quote.formatting ?? [],
    });
    text.className = 'quote-text';
  } else {
    text = el('span', 'quote-text', (a ? quoteLabel(a) : null) || 'Attachment');
  }
  const authorLine = nameLine(
    nameOf(quote.authorConversationId),
    author,
    'quote-author'
  );
  // A private reply to a group message names the group, as Signal 8.39.
  if (quote.group) {
    const group = conversations.get(quote.group.conversationId);
    authorLine.append(
      el(
        'span',
        'quote-group',
        `· ${group ? displayTitle(group) : (quote.group.title ?? 'Unknown group')}`
      )
    );
  }
  box.append(authorLine, text);
  if (a?.hasThumbnail && m) {
    addQuoteThumb(
      box,
      `api/thumbnail?${new URLSearchParams({
        messageId: m.id,
        quote: '1',
        width: String(previewWidth(QUOTE_THUMB_PX)),
      })}`
    );
  }
  if (link && !quote.group) {
    const group = conversations.get(link.groupConversationId);
    box.append(
      el(
        'span',
        'quote-from',
        `Replied privately from ${group ? displayTitle(group) : 'a group'}`
      )
    );
  }
  return box;
}

function renderReactions(m) {
  const counts = new Map();
  for (const r of m.reactions) {
    const entry = counts.get(r.emoji) ?? { count: 0, mine: false };
    entry.count += 1;
    entry.mine ||= r.fromMe;
    counts.set(r.emoji, entry);
  }
  const box = el('span', 'reactions');
  for (const [emoji, { count, mine }] of counts) {
    const chip = el('button', `reaction${mine ? ' mine' : ''}`);
    chip.type = 'button';
    chip.append(el('span', 'emoji', emoji));
    if (count > 1) {
      chip.append(el('span', 'count', String(count)));
    }
    chip.title = m.reactions
      .filter(r => r.emoji === emoji)
      .map(r => (r.fromMe ? 'You' : nameOf(r.authorConversationId)))
      .join(', ');
    chip.addEventListener('click', e => {
      e.stopPropagation();
      openReactionViewer(m, box, emoji);
    });
    box.append(chip);
  }
  return box;
}

// As Signal's reaction viewer: an All tab and one per emoji, then who
// reacted. Our own row takes the reaction back, as picking it again would.
function openReactionViewer(m, anchor, selected) {
  closePopovers();
  const viewer = $('reaction-viewer');
  const counts = new Map();
  for (const r of m.reactions) {
    counts.set(r.emoji, (counts.get(r.emoji) ?? 0) + 1);
  }
  const tabs = el('div', 'viewer-tabs');
  const list = el('div', 'viewer-list');
  const show = emoji => {
    for (const tab of tabs.children) {
      tab.classList.toggle('active', tab.dataset.emoji === (emoji ?? ''));
    }
    list.replaceChildren(
      ...m.reactions
        .filter(r => emoji === null || r.emoji === emoji)
        .toSorted((a, b) => Number(b.fromMe) - Number(a.fromMe))
        .map(r => {
          const id = r.authorConversationId;
          const row = el('div', 'viewer-row');
          const who = authorOf(id) ?? { title: nameOf(id) };
          const name = el('span', 'viewer-name', r.fromMe ? 'You' : nameOf(id));
          row.append(avatar(id, who, 36), name, el('span', 'emoji', r.emoji));
          if (r.fromMe && canReact()) {
            row.classList.add('mine');
            name.append(el('span', 'sub', 'Click to remove'));
            row.addEventListener('click', e => {
              e.stopPropagation();
              closePopovers();
              sendReaction(m, r.emoji, true);
            });
          }
          return row;
        })
    );
  };
  const tab = (emoji, label) => {
    const button = el('button', 'viewer-tab');
    button.type = 'button';
    button.dataset.emoji = emoji ?? '';
    button.append(...label);
    button.addEventListener('click', e => {
      e.stopPropagation();
      show(emoji);
    });
    tabs.append(button);
  };
  tab(null, [el('span', '', `All ${m.reactions.length}`)]);
  for (const [emoji, count] of counts) {
    tab(emoji, [el('span', 'emoji', emoji), el('span', '', String(count))]);
  }
  viewer.replaceChildren(tabs, list);
  show(counts.size > 1 ? selected : null);
  placePopover(viewer, anchor);
}

function canReact() {
  return capabilities.includes('messages.react');
}

function canReplyTo(m) {
  return m.kind !== 'deleted' && m.kind !== 'unsupported';
}

function actionButton(name, label, onClick) {
  const button = el('button', 'icon-button');
  button.type = 'button';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.append(icon(name));
  button.addEventListener('click', e => {
    e.stopPropagation();
    onClick(button);
  });
  return button;
}

function renderActions(m) {
  const actions = el('span', 'actions');
  if (canReact() && canReplyTo(m)) {
    actions.append(
      actionButton('react', 'React', button => openReactionPicker(m, button))
    );
  }
  if (canReplyTo(m)) {
    actions.append(actionButton('reply', 'Reply', () => startReply(m)));
  }
  if (spokenText(m)) {
    actions.append(actionButton('speak', 'Read aloud', () => readAloud(m)));
  }
  actions.append(
    actionButton('more', 'More actions', button => openMoreMenu(m, button))
  );
  return actions;
}

// --- read aloud (decision F68) -------------------------------------------------
// Reads a message with the computer's own text-to-speech voice. Spoilers
// stay hidden: they're read as "spoiler".

let speakingId = null;

function spokenBody(m) {
  const body = m.body ?? '';
  const spoilers = (m.formatting ?? [])
    .filter(f => f.style === 'spoiler')
    .sort((a, b) => b.start - a.start);
  let text = body;
  for (const f of spoilers) {
    text = `${text.slice(0, f.start)} spoiler ${text.slice(f.start + f.length)}`;
  }
  return text.trim();
}

function spokenText(m) {
  if (!canReplyTo(m)) {
    return '';
  }
  const parts = [];
  const body = spokenBody(m);
  if (body) {
    parts.push(body);
  }
  (m.attachments ?? []).forEach((a, i) => {
    const said = transcripts.get(`${m.id}:${i}`)?.text;
    if (said) {
      parts.push(said);
    }
  });
  return parts.join('. ');
}

function readAloud(m) {
  const synth = window.speechSynthesis;
  if (!synth || typeof SpeechSynthesisUtterance === 'undefined') {
    toast("This browser can't read aloud.");
    return;
  }
  if (speakingId === m.id && (synth.speaking || synth.pending)) {
    synth.cancel();
    speakingId = null;
    return;
  }
  synth.cancel();
  const text = spokenText(m);
  if (!text) {
    return;
  }
  if (synth.getVoices().length === 0) {
    toast(
      "No text-to-speech voice found. Add one in your computer's speech or language settings, then reload."
    );
  }
  const from =
    m.direction === 'outgoing'
      ? 'You'
      : (m.author?.title ?? nameOf(m.authorConversationId));
  const utterance = new SpeechSynthesisUtterance(`${from} said: ${text}`);
  utterance.onend = () => {
    if (speakingId === m.id) {
      speakingId = null;
    }
  };
  speakingId = m.id;
  synth.speak(utterance);
}

// --- attachments ---------------------------------------------------------------

function formatSize(bytes) {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(0)} KB`;
  }
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function attachmentParams(m, index, extra = {}) {
  return new URLSearchParams({
    messageId: m.id,
    index: String(index),
    ...extra,
  });
}

// A name to save an attachment under. Photos usually come without one, so
// it gets the date and an extension from its type (signal-2026-11-09-...).
const SAVE_EXTENSIONS = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
  'image/svg+xml': 'svg',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'audio/mpeg': 'mp3',
  'audio/aac': 'aac',
  'audio/mp4': 'm4a',
  'audio/ogg': 'ogg',
  'application/pdf': 'pdf',
};

function saveName(m, a) {
  const ext = SAVE_EXTENSIONS[(a.contentType ?? '').toLowerCase()];
  if (a.fileName) {
    return /\.[a-z0-9]{1,8}$/i.test(a.fileName) || !ext
      ? a.fileName
      : `${a.fileName}.${ext}`;
  }
  const d = new Date(m.sentAt ?? m.timestamp ?? Date.now());
  const pad = n => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  return `signal-${stamp}${ext ? `.${ext}` : ''}`;
}

function attachmentUrl(m, index, a, extra = {}) {
  return `api/attachment?${attachmentParams(m, index, {
    name: saveName(m, a),
    ...extra,
  })}`;
}

function kindOf(a) {
  const type = a.contentType.split('/')[0];
  if (a.isVoiceMessage || type === 'audio') {
    return 'audio';
  }
  if (type === 'image') {
    return 'image';
  }
  if (type === 'video') {
    return a.isGif ? 'gif' : 'video';
  }
  return 'file';
}

function requestDownload(m) {
  api('api/download', { messageId: m.id }).catch(error =>
    toast(`Couldn't download (${error.code ?? error.message}).`)
  );
}

// The status line on media that is not on this computer yet.
function downloadState(m, a) {
  if (a.state === 'downloading') {
    return el('span', 'media-state', 'Downloading…');
  }
  if (a.state === 'failed') {
    return el('span', 'media-state', "Couldn't download");
  }
  const button = el(
    'button',
    'media-state action',
    `Download · ${formatSize(a.size)}`
  );
  button.type = 'button';
  button.addEventListener('click', e => {
    e.stopPropagation();
    requestDownload(m);
  });
  return button;
}

// Device pixels for an image drawn this many CSS pixels wide, in steps so
// the browser's cache still works after a zoom change.
function previewWidth(cssWidth) {
  const px = cssWidth * Math.max(1, window.devicePixelRatio || 1);
  return Math.min(1600, Math.ceil(px / 160) * 160);
}

function mediaBox(a, multiple) {
  const box = el('span', `media${multiple ? ' tile' : ''}`);
  if (!multiple && a.width && a.height) {
    // Keep the shape before the image arrives, as Signal does.
    const width = Math.min(320, a.width);
    box.style.width = `${width}px`;
    box.style.aspectRatio = `${a.width} / ${Math.max(1, a.height)}`;
  }
  return box;
}

// Blur media until clicked (decision F55), as Backchannel Android: in every
// chat or in chosen ones. A click shows it, for as long as the page is open.
let viewPrefs = { blurAll: false, blurChats: [] };
const revealedMedia = new Set();

function isBlurred(conversationId) {
  return viewPrefs.blurAll || viewPrefs.blurChats.includes(conversationId);
}

async function loadViewPrefs() {
  try {
    viewPrefs = await api('api/viewPrefs');
  } catch {
    viewPrefs = { blurAll: false, blurChats: [] };
  }
}

async function saveViewPrefs(next) {
  try {
    viewPrefs = await api('api/viewPrefs', next);
  } catch (error) {
    toast(`Not saved (${error.code ?? error.message}).`);
    return;
  }
  renderMessages();
}

// Auto-reply and auto-save (decision F56), as Backchannel Android v14. The
// helper on the server does both, so they work with no page open.
let autoReplySettings = { enabled: false, text: '', cooldownHours: 12 };
let autoSaveSettings = { all: false, chats: [], skip: [] };

async function loadAutomation() {
  try {
    [autoReplySettings, autoSaveSettings] = await Promise.all([
      api('api/autoReply'),
      api('api/autoSave'),
    ]);
  } catch {
    // Older helper: both stay off.
  }
}

async function saveAutoReply(change) {
  try {
    autoReplySettings = await api('api/autoReply', {
      ...autoReplySettings,
      ...change,
    });
  } catch (error) {
    toast(`Not saved (${error.code ?? error.message}).`);
  }
}

async function saveAutoSave(next) {
  try {
    autoSaveSettings = await api('api/autoSave', next);
  } catch (error) {
    toast(`Not saved (${error.code ?? error.message}).`);
  }
}

// As the helper decides (autoSave.mjs wants()).
function savedByAll(c) {
  return (
    autoSaveSettings.all && !(c.type === 'group' && (c.archived || c.muted))
  );
}

function savesMedia(c) {
  const { chats, skip = [] } = autoSaveSettings;
  if (skip.includes(c.id)) {
    return false;
  }
  return chats.includes(c.id) || savedByAll(c);
}

// On: pick the chat (and stop leaving it out). Off: with "every chat" on,
// leave it out; otherwise just unpick it.
function setChatAutoSave(c, on) {
  const chats = new Set(autoSaveSettings.chats);
  const skip = new Set(autoSaveSettings.skip ?? []);
  if (on) {
    skip.delete(c.id);
    if (!savedByAll(c)) {
      chats.add(c.id);
    }
  } else {
    chats.delete(c.id);
    if (autoSaveSettings.all) {
      skip.add(c.id);
    }
  }
  saveAutoSave({ ...autoSaveSettings, chats: [...chats], skip: [...skip] });
}

function autoReplyText() {
  const text = el('textarea', 'auto-reply-text');
  text.rows = 3;
  text.maxLength = 1000;
  text.placeholder = "I'm away right now and will reply when I'm back.";
  text.value = autoReplySettings.text;
  text.addEventListener('change', () => saveAutoReply({ text: text.value }));
  return text;
}

function toggleChatBlur(conversationId) {
  const chats = new Set(viewPrefs.blurChats);
  if (chats.has(conversationId)) {
    chats.delete(conversationId);
  } else {
    chats.add(conversationId);
  }
  saveViewPrefs({ ...viewPrefs, blurChats: [...chats] });
}

function renderVisual(m, a, index, multiple) {
  const box = renderVisualContent(m, a, index, multiple);
  const key = `${m.id}:${index}`;
  if (isBlurred(m.conversationId) && !revealedMedia.has(key)) {
    box.classList.add('blurred');
    box.title = 'Click to show';
    const reveal = ev => {
      if (!box.classList.contains('blurred')) {
        return;
      }
      ev.preventDefault();
      ev.stopImmediatePropagation();
      revealedMedia.add(key);
      box.classList.remove('blurred');
      box.removeAttribute('title');
    };
    box.addEventListener('click', reveal, { capture: true });
  }
  return box;
}

function renderVisualContent(m, a, index, multiple) {
  const box = mediaBox(a, multiple);
  const kind = kindOf(a);
  if (kind === 'gif' && a.state === 'ready') {
    const video = el('video');
    video.src = attachmentUrl(m, index, a);
    video.autoplay = true;
    video.loop = true;
    video.muted = true;
    video.playsInline = true;
    box.append(video);
    return box;
  }
  // A GIF file animates in the chat, as in Signal; a thumbnail would be
  // its first frame only.
  const animated = a.contentType === 'image/gif' && a.state === 'ready';
  if (a.hasThumbnail || animated) {
    const img = el('img');
    img.alt = a.caption ?? '';
    img.loading = 'lazy';
    img.src = animated
      ? attachmentUrl(m, index, a)
      : `api/thumbnail?${attachmentParams(m, index, {
          width: String(previewWidth(multiple ? 160 : 320)),
        })}`;
    box.append(img);
  } else {
    box.classList.add('placeholder');
  }
  if (kind === 'video' || kind === 'gif') {
    const play = el('span', 'play');
    play.append(icon('play'));
    box.append(play);
  }
  if (a.state !== 'ready') {
    box.append(downloadState(m, a));
    return box;
  }
  box.classList.add('clickable');
  box.addEventListener('click', () => openLightbox(m, index));
  return box;
}

// Voice-note transcripts (decision F60), as Backchannel Android: the
// helper has a speech server on your own machine transcribe each voice
// note. Off unless the kit's transcribe service is set up.
let transcribeEnabled = false;
// `${messageId}:${index}` -> { state: 'pending' | 'done' | 'failed', text }
const transcripts = new Map();

async function loadTranscribe() {
  try {
    transcribeEnabled = (await api('api/transcribe/status')).enabled === true;
  } catch {
    transcribeEnabled = false;
  }
}

function transcriptKeys(m) {
  return transcribeEnabled
    ? (m.attachments ?? []).map(
        (a, i) => transcripts.get(`${m.id}:${i}`)?.state ?? null
      )
    : null;
}

async function fetchTranscript(m, index) {
  const key = `${m.id}:${index}`;
  transcripts.set(key, { state: 'pending' });
  try {
    const { text } = await api(
      `api/transcript?${new URLSearchParams({ messageId: m.id, index: String(index) })}`
    );
    transcripts.set(key, { state: 'done', text });
  } catch {
    transcripts.set(key, { state: 'failed' });
  }
  if (messages.has(m.id)) {
    renderMessages();
  }
}

function transcriptView(m, index) {
  const key = `${m.id}:${index}`;
  const entry = transcripts.get(key);
  if (!entry) {
    fetchTranscript(m, index);
    return el('span', 'transcript pending', 'Transcribing…');
  }
  if (entry.state === 'pending') {
    return el('span', 'transcript pending', 'Transcribing…');
  }
  if (entry.state === 'failed') {
    const retry = el(
      'button',
      'transcript pending',
      "Couldn't transcribe. Try again"
    );
    retry.type = 'button';
    retry.addEventListener('click', () => fetchTranscript(m, index));
    return retry;
  }
  return entry.text
    ? el('span', 'transcript', entry.text)
    : el('span', 'transcript pending', 'No speech');
}

function renderAudio(m, a, index) {
  const box = el('span', 'audio');
  if (a.state === 'ready') {
    const audio = el('audio');
    audio.controls = true;
    audio.preload = 'metadata';
    audio.src = attachmentUrl(m, index, a);
    box.append(audio);
    if (a.isVoiceMessage && transcribeEnabled) {
      const voice = el('span', 'voice');
      voice.append(box, transcriptView(m, index));
      return voice;
    }
  } else {
    box.append(
      el(
        'span',
        'file-name',
        a.isVoiceMessage ? 'Voice message' : (a.fileName ?? 'Audio')
      ),
      downloadState(m, a)
    );
  }
  return box;
}

function renderFile(m, a, index) {
  const row = el(a.state === 'ready' ? 'a' : 'span', 'file');
  const badge = el('span', 'file-icon');
  badge.textContent = (a.fileName?.split('.').pop() ?? '')
    .slice(0, 4)
    .toUpperCase();
  const text = el('span', 'file-text');
  text.append(
    el('span', 'file-name', a.fileName ?? 'File'),
    el('span', 'file-size', formatSize(a.size))
  );
  row.append(badge, text);
  if (a.state === 'ready') {
    row.href = attachmentUrl(m, index, a, { download: '1' });
    row.download = saveName(m, a);
  } else {
    row.append(downloadState(m, a));
  }
  return row;
}

function renderAttachments(m) {
  const box = el('span', 'attachments');
  const visual = [];
  m.attachments.forEach((a, index) => {
    const kind = kindOf(a);
    if (kind === 'image' || kind === 'video' || kind === 'gif') {
      visual.push([a, index]);
    }
  });
  if (visual.length > 0) {
    const grid = el('span', `media-grid${visual.length > 1 ? ' multi' : ''}`);
    for (const [a, index] of visual) {
      grid.append(renderVisual(m, a, index, visual.length > 1));
    }
    box.append(grid);
  }
  m.attachments.forEach((a, index) => {
    const kind = kindOf(a);
    if (kind === 'audio') {
      box.append(renderAudio(m, a, index));
    } else if (kind === 'file') {
      box.append(renderFile(m, a, index));
    }
  });
  const captions = m.attachments.map(a => a.caption).filter(Boolean);
  if (captions.length > 0 && !m.body) {
    box.append(el('span', 'body', captions.join('\n')));
  }
  return box;
}

function renderSticker(m) {
  const box = el('span', 'sticker');
  if (m.sticker?.ready) {
    const img = el('img');
    img.alt = m.sticker.emoji ?? 'Sticker';
    img.src = `api/attachment?${new URLSearchParams({ messageId: m.id, sticker: '1' })}`;
    box.append(img);
  } else {
    box.append(el('span', 'body note', `Sticker ${m.sticker?.emoji ?? ''}`));
    const button = el('button', 'media-state action', 'Download');
    button.type = 'button';
    button.addEventListener('click', () => requestDownload(m));
    box.append(button);
  }
  return box;
}

// Full-size view of a message's photos and videos, like Signal's: arrows,
// arrow keys or a swipe move between them, the strip below jumps to one.
let lightbox = null;

function lightboxItems(m) {
  return m.attachments.flatMap((a, index) =>
    ['image', 'video', 'gif'].includes(kindOf(a)) && a.state === 'ready'
      ? [index]
      : []
  );
}

// Delete just this photo for me, keeping the message and its text
// (decision F55). Synced to your linked devices, as Signal's All media
// "Delete" is.
// A starred message stays until it is unstarred (decision F63); the
// helper refuses too.
function keptByStar(m) {
  if (!starredIds.has(m.id)) {
    return false;
  }
  toast("Starred messages aren't deleted. Unstar it first.");
  return true;
}

async function deleteLightboxItem() {
  if (!lightbox) {
    return;
  }
  const { m, items, pos } = lightbox;
  if (keptByStar(m)) {
    return;
  }
  const index = items[pos];
  const what = kindOf(m.attachments[index]) === 'image' ? 'photo' : 'item';
  if (
    !window.confirm(
      `Delete this ${what} for you? The message${m.body ? ' and its text' : ''} stay${m.body ? '' : 's'}.`
    )
  ) {
    return;
  }
  try {
    await api('api/delete', {
      messageId: m.id,
      forEveryone: false,
      attachmentIndex: index,
    });
  } catch (error) {
    toast(`Not deleted (${error.code ?? error.message}).`);
    return;
  }
  closeLightbox();
  toast('Deleted.');
}

// Deletes every attachment of a message for me, keeping its text.
async function deleteAttachmentsOnly(m) {
  if (keptByStar(m)) {
    return;
  }
  if (!window.confirm('Delete the attachments for you? The text stays.')) {
    return;
  }
  try {
    for (let i = m.attachments.length - 1; i >= 0; i -= 1) {
      // oxlint-disable-next-line no-await-in-loop
      await api('api/delete', {
        messageId: m.id,
        forEveryone: false,
        attachmentIndex: i,
      });
    }
  } catch (error) {
    toast(`Not deleted (${error.code ?? error.message}).`);
  }
}

function openLightbox(m, index) {
  const items = lightboxItems(m);
  lightbox = {
    m,
    items,
    pos: Math.max(0, items.indexOf(index)),
    gallery: null,
  };
  $('lightbox-goto').hidden = true;
  $('lightbox-delete').hidden = !m.id || m.kind !== 'text';
  closePhotoReply();
  renderLightboxStrip();
  showLightboxItem();
  $('lightbox').hidden = false;
}

function showLightboxItem() {
  const { m, items, pos } = lightbox;
  const index = items[pos];
  const a = m.attachments[index];
  let content;
  if (kindOf(a) === 'image') {
    content = el('img');
    content.alt = a.caption ?? '';
  } else {
    content = el('video');
    content.controls = true;
    content.autoplay = true;
    content.loop = a.isGif;
    content.playsInline = true;
  }
  content.src = attachmentUrl(m, index, a);
  // Replacing the stage drops (and so stops) a playing video.
  endZoom();
  $('lightbox-stage').replaceChildren(content);
  if (content.tagName === 'IMG') {
    // Zoom (decision F84): a magnifier by the photo's top right corner.
    const zoom = el('button', 'icon-button lightbox-zoom');
    zoom.type = 'button';
    zoom.title = 'Zoom (scroll to zoom, drag to move)';
    zoom.setAttribute('aria-label', 'Zoom');
    zoom.append(icon('zoom'));
    zoom.addEventListener('click', e => {
      e.stopPropagation();
      toggleZoom();
    });
    $('lightbox-stage').append(zoom);
    content.addEventListener('load', placeZoomButton);
    content.addEventListener('dblclick', e => {
      e.stopPropagation();
      toggleZoom(e.clientX, e.clientY);
    });
  }
  $('lightbox-caption').textContent = a.caption ?? '';
  $('lightbox-save').href = attachmentUrl(m, index, a, { download: '1' });
  $('lightbox-save').download = saveName(m, a);
  $('lightbox-reply').hidden = !canSend() || !m.conversationId;
  const several = items.length > 1;
  $('lightbox-count').textContent = several
    ? `${pos + 1} of ${items.length}`
    : '';
  $('lightbox').classList.toggle('several', several);
  // Hidden but keeping its place, so the photo stays centred.
  $('lightbox-prev').classList.toggle('off', pos === 0);
  $('lightbox-next').classList.toggle('off', pos === items.length - 1);
  for (const [i, thumb] of [
    ...$('lightbox-strip').querySelectorAll('button'),
  ].entries()) {
    thumb.classList.toggle('current', i === pos);
    if (i === pos) {
      thumb.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }
  // The neighbours' photos load ahead, so stepping is instant.
  for (const near of [pos - 1, pos + 1]) {
    const i = items[near];
    if (i !== undefined && kindOf(m.attachments[i]) === 'image') {
      new Image().src = attachmentUrl(m, i, m.attachments[i]);
    }
  }
}

function renderLightboxStrip() {
  const { m, items } = lightbox;
  const strip = $('lightbox-strip');
  strip.hidden = items.length < 2;
  strip.replaceChildren(
    ...(items.length < 2 ? [] : items).map((index, pos) => {
      const a = m.attachments[index];
      const thumb = el('button', 'lightbox-thumb');
      thumb.type = 'button';
      thumb.setAttribute('aria-label', `${pos + 1} of ${items.length}`);
      if (a.hasThumbnail) {
        const img = el('img');
        img.alt = '';
        img.src = `api/thumbnail?${attachmentParams(m, index, {
          width: String(previewWidth(56)),
        })}`;
        thumb.append(img);
      }
      if (kindOf(a) !== 'image') {
        thumb.append(icon('play'));
      }
      thumb.addEventListener('click', () => stepLightbox(pos - lightbox.pos));
      return thumb;
    })
  );
}

function stepLightbox(delta) {
  if (!lightbox) {
    return;
  }
  const pos = lightbox.pos + delta;
  if (pos < 0 || pos >= lightbox.items.length || delta === 0) {
    return;
  }
  lightbox.pos = pos;
  showLightboxItem();
}

// Reply to one photo of an album (decision F47), as Backchannel Android
// bc9: a new message quoting the original, carrying that photo again (a
// quote alone shows the album's first photo on phones), with a comment as
// its text. No emoji row (Mike, 2026-11-06). Like any reply it can also
// carry photos, GIFs and files of your own (they go after the photo, in the
// same message), or a sticker (decision F53).
let photoReplyFiles = [];

function openPhotoReply() {
  const form = $('lightbox-reply-form');
  if (!form.hidden) {
    closePhotoReply();
    return;
  }
  form.hidden = false;
  $('lightbox-reply-text').value = '';
  setPhotoReplyFiles([]);
  $('lightbox-reply-text').focus();
}

function closePhotoReply() {
  $('lightbox-reply-form').hidden = true;
  setPhotoReplyFiles([]);
}

function addPhotoReplyFiles(fileList) {
  const list = [...photoReplyFiles];
  for (const file of fileList) {
    // The photo you're replying to takes one place.
    if (list.length >= MAX_DRAFTS - 1) {
      toast(`Up to ${MAX_DRAFTS - 1} at a time.`);
      break;
    }
    list.push({
      file,
      url:
        file.type.startsWith('image/') || file.isGif
          ? URL.createObjectURL(file)
          : null,
    });
  }
  setPhotoReplyFiles(list);
  $('lightbox-reply-text').focus();
}

function setPhotoReplyFiles(list) {
  for (const old of photoReplyFiles) {
    if (old.url && !list.includes(old)) {
      URL.revokeObjectURL(old.url);
    }
  }
  photoReplyFiles = list;
  const box = $('lightbox-reply-extras');
  box.hidden = list.length === 0;
  box.replaceChildren(
    ...list.map(draft => {
      const chip = el('div', 'lightbox-reply-extra');
      if (draft.url && draft.file.isGif) {
        const video = el('video');
        video.src = draft.url;
        video.muted = true;
        video.loop = true;
        video.autoplay = true;
        video.playsInline = true;
        chip.append(video);
      } else if (draft.url) {
        const img = el('img');
        img.src = draft.url;
        img.alt = draft.file.name;
        chip.append(img);
      } else {
        chip.append(el('span', 'lightbox-reply-extra-name', draft.file.name));
      }
      const remove = el('button', 'lightbox-reply-extra-remove', '×');
      remove.type = 'button';
      remove.title = 'Remove';
      remove.setAttribute('aria-label', `Remove ${draft.file.name}`);
      remove.addEventListener('click', () =>
        setPhotoReplyFiles(photoReplyFiles.filter(d => d !== draft))
      );
      chip.append(remove);
      return chip;
    })
  );
}

// Sends the photo with the comment and any added files, quoting the
// original. Returns the sent message, or null.
async function sendPhotoReplyMessage(text) {
  const { m, items, pos } = lightbox;
  const index = items[pos];
  const a = m.attachments[index];
  const res = await fetch(attachmentUrl(m, index, a));
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const blob = await res.blob();
  const photo = new File([blob], a.fileName ?? 'photo', {
    type: a.contentType || blob.type,
  });
  const attachmentUploadIds = [];
  for (const file of [photo, ...photoReplyFiles.map(d => d.file)]) {
    // oxlint-disable-next-line no-await-in-loop
    attachmentUploadIds.push(await uploadFile(file));
  }
  const { message } = await api('api/send', {
    conversationId: m.conversationId,
    body: text.trim(),
    attachmentUploadIds,
    quoteMessageId: m.id,
  });
  return message ?? null;
}

async function sendPhotoReply(text, sticker = null) {
  if (!lightbox || (!text.trim() && photoReplyFiles.length === 0 && !sticker)) {
    return;
  }
  const form = $('lightbox-reply-form');
  form.classList.add('busy');
  try {
    const sent = await sendPhotoReplyMessage(text);
    // A sticker can't carry the photo, so it follows as a reply to the
    // message that does: phones then show the right photo in its quote.
    if (sticker) {
      await api('api/sendSticker', {
        conversationId: lightbox?.m.conversationId ?? sent?.conversationId,
        packId: sticker.packId,
        stickerId: sticker.stickerId,
        ...(sent?.id ? { quoteMessageId: sent.id } : {}),
      });
    }
    closePhotoReply();
    toast('Reply sent.');
  } catch (error) {
    toast(`Not sent (${error.code ?? error.message}).`);
  } finally {
    form.classList.remove('busy');
  }
}

// --- photo zoom (decision F84) ------------------------------------------------
// Off: the photo fits the viewer. On: scroll zooms around the pointer (1x
// to 10x, a small photo's pixels too), drag moves it, double-click or the
// magnifier (or Escape) goes back.
let zoom = null;

function zoomImage() {
  return $('lightbox-stage').querySelector('img');
}

function placeZoomButton() {
  const img = zoomImage();
  const button = $('lightbox-stage').querySelector('.lightbox-zoom');
  if (!img || !button) {
    return;
  }
  button.replaceChildren(icon(zoom ? 'zoomOut' : 'zoom'));
  button.title = zoom ? 'Back to fit' : 'Zoom (scroll to zoom, drag to move)';
  const stage = $('lightbox-stage').getBoundingClientRect();
  if (zoom) {
    button.style.left = `${stage.width - button.offsetWidth - 8}px`;
    button.style.top = '8px';
    return;
  }
  const r = img.getBoundingClientRect();
  const left = Math.min(
    r.right - stage.left + 6,
    stage.width - button.offsetWidth
  );
  const top = Math.max(0, r.top - stage.top - button.offsetHeight - 6);
  button.style.left = `${left}px`;
  button.style.top = `${top}px`;
}

function applyZoom() {
  const img = zoomImage();
  if (img && zoom) {
    img.style.transform = `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})`;
  }
}

// Keeps the photo point under (cx, cy) there while the scale changes.
function zoomAt(cx, cy, scale) {
  const next = Math.min(10, Math.max(1, scale));
  const px = (cx - zoom.left - zoom.x) / zoom.scale;
  const py = (cy - zoom.top - zoom.y) / zoom.scale;
  zoom.scale = next;
  zoom.x = cx - zoom.left - next * px;
  zoom.y = cy - zoom.top - next * py;
  applyZoom();
}

function toggleZoom(cx, cy) {
  const img = zoomImage();
  if (!img) {
    return;
  }
  if (zoom) {
    endZoom();
    return;
  }
  const r = img.getBoundingClientRect();
  zoom = { left: r.left, top: r.top, x: 0, y: 0, scale: 1, drag: null };
  img.style.setProperty('--fit-width', `${r.width}px`);
  img.style.setProperty('--fit-height', `${r.height}px`);
  $('lightbox-stage').classList.add('zoomed');
  img.style.transformOrigin = '0 0';
  // A small photo first goes to its own size or twice the shown one.
  const fit = r.width / (img.naturalWidth || r.width);
  zoomAt(
    cx ?? r.left + r.width / 2,
    cy ?? r.top + r.height / 2,
    Math.max(2, 1 / fit)
  );
  placeZoomButton();
}

function endZoom() {
  if (!zoom) {
    return;
  }
  zoom = null;
  $('lightbox-stage').classList.remove('zoomed');
  const img = zoomImage();
  if (img) {
    img.style.transform = '';
    img.style.removeProperty('--fit-width');
    img.style.removeProperty('--fit-height');
  }
  placeZoomButton();
}

$('lightbox-stage').addEventListener(
  'wheel',
  e => {
    if (!zoom) {
      return;
    }
    e.preventDefault();
    zoomAt(e.clientX, e.clientY, zoom.scale * Math.exp(-e.deltaY * 0.0015));
  },
  { passive: false }
);
$('lightbox-stage').addEventListener('pointerdown', e => {
  if (!zoom || e.target.closest('.lightbox-zoom')) {
    return;
  }
  e.preventDefault();
  zoom.drag = { x: e.clientX - zoom.x, y: e.clientY - zoom.y, moved: false };
  $('lightbox-stage').setPointerCapture(e.pointerId);
});
$('lightbox-stage').addEventListener('pointermove', e => {
  if (!zoom?.drag) {
    return;
  }
  zoom.x = e.clientX - zoom.drag.x;
  zoom.y = e.clientY - zoom.drag.y;
  zoom.drag.moved = true;
  applyZoom();
});
$('lightbox-stage').addEventListener('pointerup', () => {
  if (zoom?.drag) {
    zoom.dragged = zoom.drag.moved;
    zoom.drag = null;
  }
});
window.addEventListener('resize', () => {
  if (lightbox) {
    endZoom();
    placeZoomButton();
  }
});

function closeLightbox() {
  endZoom();
  lightbox = null;
  closePhotoReply();
  $('lightbox').hidden = true;
  $('lightbox-stage').replaceChildren();
  $('lightbox-strip').replaceChildren();
}

// --- all media (decision F31) ---------------------------------------------------

// As Signal's "All media": a chat's photos and videos, voice notes and
// audio, links and files, newest first, by month. A photo opens in the
// viewer, which steps only through that message's (Mike's preference).
const GALLERY_TABS = [
  ['media', 'Media'],
  ['audio', 'Audio'],
  ['links', 'Links'],
  ['files', 'Files'],
];
let gallery = null;

function openGallery(conversationId) {
  const c = conversations.get(conversationId);
  if (!c) {
    return;
  }
  closePopovers();
  closeDetails();
  gallery = { conversationId, kind: 'media' };
  $('gallery-search').value = '';
  $('gallery-title').textContent = `All media · ${displayTitle(c)}`;
  $('gallery').hidden = false;
  showGalleryTab('media');
}

function closeGallery() {
  gallery = null;
  $('gallery').hidden = true;
  $('gallery-body').replaceChildren();
}

// Search inside All media (decision F55): names, captions, message text,
// file names and links, over everything the chat has (pages load as needed).
function galleryMatches(g, item) {
  const query = g.query;
  if (!query) {
    return true;
  }
  const m = g.messages.get(item.messageId);
  if (!m) {
    return false;
  }
  const a = m.attachments?.[item.index];
  const p = g.kind === 'links' ? m.previews?.[item.index] : null;
  const who =
    m.direction === 'outgoing' ? 'You' : nameOf(m.authorConversationId);
  return [
    who,
    m.body,
    a?.fileName,
    a?.caption,
    p?.url,
    p?.title,
    p?.description,
  ]
    .filter(Boolean)
    .some(text => text.toLowerCase().includes(query));
}

function showGalleryTab(kind) {
  gallery = {
    query: $('gallery-search').value.trim().toLowerCase(),
    conversationId: gallery.conversationId,
    kind,
    items: [],
    messages: new Map(),
    cursor: null,
    done: false,
    loading: false,
    seq: (gallery.seq ?? 0) + 1,
  };
  for (const tab of $('gallery-tabs').querySelectorAll('button')) {
    tab.classList.toggle('active', tab.dataset.kind === kind);
  }
  $('gallery-body').replaceChildren();
  $('gallery-body').scrollTop = 0;
  loadGalleryPage();
}

async function loadGalleryPage() {
  const g = gallery;
  if (!g || g.loading || g.done) {
    return;
  }
  g.loading = true;
  const params = new URLSearchParams({
    conversationId: g.conversationId,
    kind: g.kind,
    ...(g.cursor ? { cursor: g.cursor } : {}),
  });
  try {
    const page = await api(`api/media?${params}`);
    if (gallery?.seq !== g.seq) {
      return;
    }
    for (const m of page.messages) {
      g.messages.set(m.id, m);
    }
    g.items.push(...page.items);
    g.cursor = page.nextCursor;
    g.done = !page.nextCursor;
  } catch (error) {
    g.done = true;
    toast(`Couldn't load media (${error.code ?? error.message}).`);
  } finally {
    g.loading = false;
  }
  renderGallery();
  // Fill the window before waiting for a scroll; a search reads it all.
  const body = $('gallery-body');
  if (!g.done && (g.query || body.scrollHeight <= body.clientHeight + 200)) {
    loadGalleryPage();
  }
}

function galleryMonth(ms) {
  const d = new Date(ms);
  const now = new Date();
  if (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth()
  ) {
    return 'This month';
  }
  return d.toLocaleDateString([], {
    month: 'long',
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}

function galleryShowInChat(m) {
  const button = el('button', 'icon-button gallery-goto');
  button.type = 'button';
  button.title = 'Show in chat';
  button.setAttribute('aria-label', 'Show in chat');
  button.append(icon('goto'));
  button.addEventListener('click', ev => {
    ev.preventDefault();
    ev.stopPropagation();
    closeGallery();
    jumpToMessage(m);
  });
  return button;
}

function galleryRow(m, kind, index) {
  const row = el('div', `gallery-row gallery-${kind}`);
  const meta = el(
    'div',
    'gallery-meta sub',
    `${m.direction === 'outgoing' ? 'You' : nameOf(m.authorConversationId)} · ${formatTime(m.sentAt)}`
  );
  if (kind === 'audio') {
    const a = m.attachments[index];
    row.append(
      el(
        'div',
        'gallery-row-name',
        a.isVoiceMessage ? 'Voice message' : (a.fileName ?? 'Audio')
      ),
      renderAudio(m, a, index),
      meta
    );
  } else if (kind === 'files') {
    row.append(renderFile(m, m.attachments[index], index), meta);
  } else {
    const card = renderLinkPreview(m, m.previews[index], index);
    card.append(el('span', 'gallery-url', m.previews[index].url));
    row.append(card, meta);
  }
  row.append(galleryShowInChat(m));
  return row;
}

function renderGallery() {
  const g = gallery;
  const body = $('gallery-body');
  const scroll = body.scrollTop;
  const sections = [];
  let current = null;
  for (const item of g.items) {
    const m = g.messages.get(item.messageId);
    if (!m || !galleryMatches(g, item)) {
      continue;
    }
    const month = galleryMonth(m.sentAt);
    if (current?.month !== month) {
      const list = el(
        'div',
        g.kind === 'media' ? 'gallery-grid' : 'gallery-list'
      );
      current = { month, list };
      sections.push(el('h3', 'gallery-month', month), list);
    }
    if (g.kind === 'media') {
      const tile = renderVisual(m, m.attachments[item.index], item.index, true);
      tile.classList.add('gallery-tile');
      tile.addEventListener('click', () => {
        if (lightbox) {
          lightbox.gallery = m;
          $('lightbox-goto').hidden = false;
        }
      });
      current.list.append(tile);
    } else {
      current.list.append(galleryRow(m, g.kind, item.index));
    }
  }
  if (sections.length === 0) {
    sections.push(
      el(
        'p',
        'gallery-empty sub',
        g.done && g.query
          ? 'Nothing matches'
          : g.done
            ? {
                media: 'No photos or videos in this chat',
                audio: 'No audio in this chat',
                links: 'No links in this chat',
                files: 'No files in this chat',
              }[g.kind]
            : 'Loading…'
      )
    );
  }
  body.replaceChildren(...sections);
  body.scrollTop = scroll;
}

// --- message text: mentions, formatting, links ----------------------------------

const URL_PATTERN = /\bhttps?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/gi;

function appendLinkified(parent, text) {
  let last = 0;
  for (const match of text.matchAll(URL_PATTERN)) {
    if (match.index > last) {
      parent.append(text.slice(last, match.index));
    }
    const link = el('a', 'link', match[0]);
    link.href = match[0];
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    parent.append(link);
    last = match.index + match[0].length;
  }
  if (last < text.length) {
    parent.append(text.slice(last));
  }
}

const STYLE_CLASS = {
  bold: 'f-bold',
  italic: 'f-italic',
  strikethrough: 'f-strike',
  monospace: 'f-mono',
  spoiler: 'f-spoiler',
  // Search matches, in snippets.
  highlight: 'f-highlight',
};

// Splits the body at every range edge and styles each piece, as Signal's
// own renderer does.
// A list line as Signal sends one: bullets, numbers, the plain dash.
const LIST_PREFIX = /^[\u2003\t ]*(?:[•◦▪*-]|\d+[.)])(?: [☐☑])? (?=\S)/;
const LIST_LINE = /(?:^|\n)[\u2003\t ]*(?:[•◦▪*-]|\d+[.)]) \S/;

function renderBody(m) {
  const body = el('span', 'body');
  if (isJumboBody(m)) {
    body.classList.add('jumbo-body');
  }
  const text = m.body ?? '';
  const mentions = m.mentions ?? [];
  const formatting = m.formatting ?? [];
  const edges = new Set([0, text.length]);
  for (const r of [...mentions, ...formatting]) {
    edges.add(Math.max(0, Math.min(text.length, r.start)));
    edges.add(Math.max(0, Math.min(text.length, r.start + r.length)));
  }
  // Lists get hanging indents (decision F42), so each line is its own
  // block; pieces are cut at line ends for that.
  const listed = LIST_LINE.test(text);
  if (listed) {
    for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) {
      edges.add(i);
      edges.add(i + 1);
    }
  }
  const lines = [];
  const newLine = lineStart => {
    const line = el('span', 'body-line');
    const prefix = LIST_PREFIX.exec(text.slice(lineStart));
    if (prefix) {
      // Wrapped lines start under the text, not under the number or bullet.
      // Widths in em of the page's font, near enough for the indent.
      let width = 0;
      for (const ch of prefix[0]) {
        width +=
          { '\u2003': 1, '\t': 2, ' ': 0.28, '.': 0.28, ')': 0.33 }[ch] ??
          (/\d/.test(ch) ? 0.62 : 0.55);
      }
      line.classList.add('list-line');
      line.style.setProperty('--hang', `${width.toFixed(2)}em`);
    }
    lines.push(line);
    body.append(line);
    return line;
  };
  let target = listed ? newLine(0) : body;
  const points = [...edges].sort((a, b) => a - b);
  for (let i = 0; i < points.length - 1; i += 1) {
    const start = points[i];
    const end = points[i + 1];
    if (listed && text[start] === '\n' && end === start + 1) {
      target = newLine(end);
      continue;
    }
    const styles = formatting
      .filter(r => r.start <= start && r.start + r.length >= end)
      .map(r => STYLE_CLASS[r.style])
      .filter(Boolean);
    const mention = mentions.find(
      r => r.start <= start && r.start + r.length >= end
    );
    let node = target;
    if (styles.length > 0) {
      node = el('span', styles.join(' '));
      if (styles.includes('f-spoiler')) {
        node.title = 'Spoiler: click to reveal';
        node.addEventListener('click', e => {
          e.stopPropagation();
          node.classList.add('revealed');
        });
      }
      target.append(node);
    }
    if (mention) {
      // One mention may span several pieces; write it once.
      if (start === mention.start) {
        node.append(el('span', 'mention', `@${mention.title ?? 'Someone'}`));
      }
    } else if (styles.includes('f-mono')) {
      node.append(text.slice(start, end));
    } else {
      appendLinkified(node, text.slice(start, end));
    }
  }
  return body;
}

function isJumboBody(m) {
  return (
    m.kind === 'text' &&
    !m.quote &&
    m.attachments.length === 0 &&
    (m.mentions ?? []).length === 0 &&
    isJumbo(m.body)
  );
}

function renderLinkPreview(m, p, index) {
  const card = el('a', 'link-preview');
  card.href = p.url;
  card.target = '_blank';
  card.rel = 'noopener noreferrer';
  if (p.hasImage) {
    const img = el('img', 'link-preview-image');
    img.alt = '';
    img.loading = 'lazy';
    img.src = `api/thumbnail?${new URLSearchParams({
      messageId: m.id,
      preview: String(index),
      width: String(previewWidth(360)),
    })}`;
    card.append(img);
  }
  const text = el('span', 'link-preview-text');
  if (p.title) {
    text.append(el('span', 'link-preview-title', p.title));
  }
  if (p.description) {
    text.append(el('span', 'link-preview-description', p.description));
  }
  let domain = p.domain;
  if (!domain) {
    try {
      domain = new URL(p.url).hostname;
    } catch {
      domain = '';
    }
  }
  text.append(el('span', 'link-preview-domain', domain));
  card.append(text);
  return card;
}

// prev/next: the neighboring messages, to group runs by the same author.
function renderMessage(m, prev, next) {
  const outgoing = m.direction === 'outgoing';
  const conversation = conversations.get(m.conversationId);
  const isGroupChat = conversation?.type === 'group';
  const sameAuthor = other =>
    other &&
    other.direction === m.direction &&
    other.authorConversationId === m.authorConversationId &&
    Math.abs(other.sentAt - m.sentAt) < 10 * 60_000;
  const firstOfRun = !sameAuthor(prev);
  const lastOfRun = !sameAuthor(next);

  const li = el('li', `msg ${outgoing ? 'out' : 'in'}`);
  if (!lastOfRun) {
    li.classList.add('run');
  }
  li.dataset.id = m.id;

  if (!outgoing && isGroupChat) {
    li.classList.add('with-avatar');
    if (lastOfRun && m.authorConversationId) {
      const who = authorOf(m.authorConversationId) ?? { title: 'Someone' };
      const face = avatar(m.authorConversationId, who, 28);
      face.classList.add('clickable');
      face.title = `About ${who.title}`;
      face.addEventListener('click', ev => {
        ev.stopPropagation();
        openPerson(m.authorConversationId, m.author ?? who);
      });
      li.append(face);
    } else {
      li.append(el('span', 'avatar-spacer'));
    }
  }

  const column = el('span', 'column');
  const jumbo =
    m.kind === 'text' &&
    !m.quote &&
    m.attachments.length === 0 &&
    isJumbo(m.body);
  const bubble = el('span', `bubble${jumbo ? ' jumbo' : ''}`);
  // As Backchannel Android: double-click reacts with your first reaction,
  // and again takes it back.
  if (canReact() && canReplyTo(m)) {
    bubble.addEventListener('mousedown', e => {
      if (e.detail > 1 && !e.target.closest('a, button, video, audio, input')) {
        e.preventDefault();
      }
    });
    bubble.addEventListener('dblclick', async e => {
      if (e.target.closest('a, button, video, audio, input, .media')) {
        return;
      }
      e.preventDefault();
      window.getSelection()?.removeAllRanges();
      const [first] = await getPreferredReactions();
      if (first) {
        const mine = m.reactions.find(r => r.fromMe)?.emoji;
        sendReaction(m, first, mine === first);
      }
    });
  }

  if (!outgoing && isGroupChat && firstOfRun) {
    const name = nameLine(nameOf(m.authorConversationId), m.author, 'author');
    if (m.authorConversationId) {
      name.classList.add('clickable');
      name.title = 'Message';
      // As Signal 8.42: the name opens your 1:1 chat with them; the photo
      // still opens their details.
      name.addEventListener('click', ev => {
        ev.stopPropagation();
        openContact(m.authorConversationId);
      });
    }
    bubble.append(name);
  }
  if (m.quote) {
    bubble.append(renderQuote(m.quote, m));
  }
  if (m.kind === 'text' && m.attachments.length > 0) {
    bubble.classList.add('has-media');
    bubble.append(renderAttachments(m));
  }
  if (m.kind === 'poll' && m.poll) {
    bubble.append(renderPoll(m));
  } else if (m.kind === 'contact' && m.contact) {
    bubble.append(renderContactCard(m));
  } else if (m.kind === 'sticker') {
    bubble.classList.add('sticker-bubble');
    bubble.append(renderSticker(m));
  } else if (m.kind !== 'text') {
    bubble.append(el('span', 'body note', summarize(m)));
  } else if (m.body) {
    if (m.previews?.length > 0) {
      bubble.classList.add('has-media');
      bubble.append(...m.previews.map((p, i) => renderLinkPreview(m, p, i)));
    }
    const body = renderBody(m);
    if (m.bodyTruncated) {
      body.append(' …');
    }
    bubble.append(body);
    if (m.sideChatRef) {
      const back = el(
        'button',
        'link-button side-chat-back',
        'Go to original message'
      );
      back.type = 'button';
      back.addEventListener('click', e => {
        e.stopPropagation();
        openSideChatOriginal(m.sideChatRef);
      });
      bubble.append(back);
    }
    const translated = translations.get(m.id);
    if (translated) {
      const box = el('div', 'translation');
      box.append(
        el('span', 'translation-label', `Translated from ${translated.from}`),
        el('span', 'translation-text', translated.text)
      );
      bubble.append(box);
    }
  }

  const meta = el('span', 'meta');
  if (starredIds.has(m.id)) {
    const star = icon('star');
    star.classList.add('star-mark');
    meta.append(star);
  }
  meta.append(formatTime(m.sentAt));
  if (m.edited) {
    // As in Signal, "Edited" opens the earlier versions (decision F39).
    const edited = el('button', 'edited-link', 'Edited');
    edited.type = 'button';
    edited.addEventListener('click', ev => {
      ev.stopPropagation();
      openEditHistory(m);
    });
    meta.append(' · ', edited);
  }
  // Problems keep their words too; the checkmarks speak for themselves.
  if (['failed', 'partiallySent', 'paused'].includes(m.sendStatus)) {
    meta.append(` · ${STATUS_TEXT[m.sendStatus]}`);
  }
  if (m.sendStatus) {
    meta.append(statusIcon(m.sendStatus));
  }
  bubble.append(meta);

  const line = el('span', 'bubble-line');
  line.append(bubble, renderActions(m));
  column.append(line);
  if (m.reactions.length > 0) {
    column.append(renderReactions(m));
  }
  const privateLink = renderPrivateLink(m);
  if (privateLink) {
    column.append(privateLink);
  }
  li.append(column);
  return li;
}

// Arrival order, as Signal (received_at, then sent_at): a reply delivered
// late belongs at the bottom, where the chat list and Signal put it, not
// back at the time it was sent.
function messageOrder(m) {
  return m.receivedAt ?? m.sentAt;
}

function sortedMessages() {
  return [...messages.values()].sort(
    (a, b) => messageOrder(a) - messageOrder(b) || a.sentAt - b.sentAt
  );
}

// Rendered messages are kept and reused while unchanged, and the list is
// patched in place, so playing media and loaded images are left alone.
const messageCache = new Map();

function cachedMessage(m, prev, next) {
  const key = JSON.stringify([
    m,
    prev?.authorConversationId,
    prev?.direction,
    prev?.sentAt,
    next?.authorConversationId,
    next?.direction,
    next?.sentAt,
    capabilities,
    formatTime(m.sentAt),
    starredIds.has(m.id),
    translations.get(m.id)?.text,
    isBlurred(m.conversationId),
    transcriptKeys(m),
  ]);
  const cached = messageCache.get(m.id);
  if (cached && cached.key === key) {
    return cached.li;
  }
  const li = renderMessage(m, prev, next);
  messageCache.set(m.id, { key, li });
  return li;
}

function patchChildren(parent, wanted) {
  wanted.forEach((node, i) => {
    if (parent.children[i] !== node) {
      parent.insertBefore(node, parent.children[i] ?? null);
    }
  });
  while (parent.children.length > wanted.length) {
    parent.lastElementChild.remove();
  }
}

function unreadLineNode() {
  if (!unreadLineEl) {
    const { count } = unreadLine;
    unreadLineEl = el('li', 'unread-line');
    unreadLineEl.setAttribute('role', 'separator');
    unreadLineEl.append(
      el(
        'span',
        '',
        count === 1 ? '1 Unread Message' : `${count} Unread Messages`
      )
    );
  }
  return unreadLineEl;
}

function nearBottom() {
  const box = $('messages');
  return box.scrollHeight - box.scrollTop - box.clientHeight < 80;
}

// Signal's button for going back down to the newest message, with the
// chat's unread count.
function renderToNewest() {
  const c = conversations.get(selectedId);
  const button = $('to-newest');
  button.hidden =
    !c || $('messages').hidden || (newerCursor === null && nearBottom());
  // Just above whatever is under the messages (composer, request bar).
  const box = $('messages');
  button.style.bottom = `${
    $('chat').clientHeight - (box.offsetTop + box.offsetHeight) + 16
  }px`;
  const unread = c?.unreadCount ?? 0;
  const badge = button.querySelector('.badge');
  badge.hidden = unread === 0;
  badge.textContent = String(unread);
}

async function goToNewest() {
  if (newerCursor !== null) {
    await showLatest();
  } else {
    const box = $('messages');
    box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' });
  }
}

// Opening a chat with unread messages: load back to the oldest unread one
// and put Signal's line above it.
async function placeUnreadLine(count) {
  const conversationId = selectedId;
  const unreadLoaded = () =>
    sortedMessages().filter(m => m.direction === 'incoming' && m.read === false)
      .length;
  for (
    let page = 0;
    unreadLoaded() < count && nextCursor && page < 20;
    page++
  ) {
    // oxlint-disable-next-line no-await-in-loop
    await loadMessages({ older: true });
    if (conversationId !== selectedId) {
      return;
    }
  }
  const oldest = sortedMessages().find(
    m => m.direction === 'incoming' && m.read === false
  );
  unreadLine = oldest ? { messageId: oldest.id, count } : null;
  unreadLineEl = null;
}

function renderMessages({ keepBottom = true, appended = false } = {}) {
  const box = $('messages');
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  const previousHeight = box.scrollHeight;
  const list = sortedMessages();
  patchChildren(
    $('message-list'),
    list.flatMap((m, i) => {
      const li = cachedMessage(m, list[i - 1], list[i + 1]);
      return m.id === unreadLine?.messageId ? [unreadLineNode(), li] : [li];
    })
  );
  for (const id of messageCache.keys()) {
    if (!messages.has(id)) {
      messageCache.delete(id);
    }
  }
  $('older').hidden = !nextCursor;
  $('newer').hidden = newerCursor === null;
  if (selecting) {
    renderSelection();
  }
  renderToNewest();
  if (appended) {
    // Newer messages went in below; the view stays where it is.
  } else if (keepBottom && atBottom) {
    box.scrollTop = box.scrollHeight;
  } else if (!keepBottom) {
    // Loading older messages: keep the same message in view.
    box.scrollTop += box.scrollHeight - previousHeight;
  }
}

function scheduleExpiry(m) {
  if (m.expiresAt === null || expiryTimers.has(m.id)) {
    return;
  }
  const delay = Math.max(0, m.expiresAt - Date.now());
  expiryTimers.set(
    m.id,
    setTimeout(
      () => {
        expiryTimers.delete(m.id);
        if (messages.delete(m.id)) {
          renderMessages();
        }
      },
      Math.min(delay, 2 ** 31 - 1)
    )
  );
}

// Backchannel's markers (decision F57), agreed with Backchannel Android:
// invisible endings other Signal apps don't show. "Send silently" asks
// Backchannel receivers not to notify; the other marks an auto-reply.
const SILENT_MARKER = '\u2063\u2064';
const AUTO_REPLY_MARKER = '\u2063\u2062';
// Group backgrounds (decision F71): an admin's photo ending in this sets
// the group's chat background; such messages aren't shown.
const GROUP_BACKGROUND_MARKER = '\u2063\u2061';
// Your own chat backgrounds from your other devices (decision F73), sent to
// Note to Self; not shown either.
const CHAT_BACKGROUND_MARKER = '\u2063\u2060';
// A side chat's first message (decision F82): its last line points back
// to the original group message and isn't shown.
const SIDE_CHAT_MARKER = '\u2063\u2063';

function isSilent(m) {
  return Boolean(m.body?.endsWith(SILENT_MARKER));
}

function withoutMarkers(m) {
  const body = m.body ?? '';
  if (body.endsWith(SIDE_CHAT_MARKER)) {
    const text = body.slice(0, -2);
    const cut = text.lastIndexOf('\nbc-side:');
    return cut < 0
      ? { ...m, body: text }
      : {
          ...m,
          body: text.slice(0, cut),
          sideChatRef: text.slice(cut + 1),
          formatting: (m.formatting ?? []).filter(
            f => f.start + f.length <= cut
          ),
        };
  }
  return body.endsWith(SILENT_MARKER) || body.endsWith(AUTO_REPLY_MARKER)
    ? { ...m, body: body.slice(0, -2) }
    : m;
}

function putMessage(message) {
  if (
    message.body?.endsWith(GROUP_BACKGROUND_MARKER) ||
    message.body?.endsWith(CHAT_BACKGROUND_MARKER)
  ) {
    messages.delete(message.id);
    return;
  }
  const m = withoutMarkers(message);
  rememberAuthors(m);
  if (m.expiresAt !== null && m.expiresAt <= Date.now()) {
    messages.delete(m.id);
    return;
  }
  messages.set(m.id, m);
  scheduleExpiry(m);
}

function clearExpiryTimers() {
  for (const timer of expiryTimers.values()) {
    clearTimeout(timer);
  }
  expiryTimers.clear();
}

async function loadNewer() {
  const conversationId = selectedId;
  if (newerCursor === null || loadingNewer) {
    return;
  }
  loadingNewer = true;
  let page;
  try {
    page = await api(
      `api/messages?${new URLSearchParams({
        conversationId,
        cursor: newerCursor,
        newer: '1',
      })}`
    );
  } catch (error) {
    toast(`Couldn't load newer messages (${error.code ?? error.message}).`);
    return;
  } finally {
    loadingNewer = false;
  }
  if (conversationId !== selectedId) {
    return;
  }
  for (const m of page.messages) {
    putMessage(m);
  }
  newerCursor = page.nextCursor;
  renderMessages({ appended: true });
  maybeMarkRead();
}

async function loadMessages({ older = false } = {}) {
  const conversationId = selectedId;
  const params = new URLSearchParams({ conversationId });
  if (older && nextCursor) {
    params.set('cursor', nextCursor);
  }
  const page = await api(`api/messages?${params}`);
  if (conversationId !== selectedId) {
    return;
  }
  for (const m of page.messages) {
    putMessage(m);
  }
  nextCursor = page.nextCursor;
  renderMessages({ keepBottom: !older });
}

// --- chat menu (Signal's header menu and the chat list's context menu) ---

const MUTE_CHOICES = [
  [60 * 60_000, 'Mute for one hour'],
  [8 * 60 * 60_000, 'Mute for eight hours'],
  [24 * 60 * 60_000, 'Mute for one day'],
  [7 * 24 * 60 * 60_000, 'Mute for one week'],
  [null, 'Mute always'],
];

const TIMER_CHOICES = [
  [0, 'Off'],
  [30, '30 seconds'],
  [5 * 60, '5 minutes'],
  [60 * 60, '1 hour'],
  [8 * 60 * 60, '8 hours'],
  [24 * 60 * 60, '1 day'],
  [7 * 24 * 60 * 60, '1 week'],
  [4 * 7 * 24 * 60 * 60, '4 weeks'],
];

function canManageChats() {
  return capabilities.includes('conversations.manage');
}

async function changeConversation(conversationId, change) {
  try {
    await api('api/conversation', { conversationId, change });
  } catch (error) {
    toast(
      change.action === 'pin' && error.code === 'PRECONDITION_FAILED'
        ? 'You can only pin up to 4 chats.'
        : error.code === 'STARRED'
          ? `This chat has starred messages (${error.message}). Unstar them first.`
          : `Not changed (${error.code ?? error.message}).`
    );
    return false;
  }
  return true;
}

function mutedUntilText(c) {
  if (!c.mutedUntil) {
    return null;
  }
  // Signal stores "always" as a far-off date.
  if (c.mutedUntil > Date.now() + 10 * 365 * 24 * 3600_000) {
    return 'Muted always';
  }
  const d = new Date(c.mutedUntil);
  const sameDay = d.toDateString() === new Date().toDateString();
  return `Muted until ${
    sameDay
      ? d.toLocaleTimeString([], hc({ hour: 'numeric', minute: '2-digit' }))
      : d.toLocaleString(
          [],
          hc({
            weekday: 'short',
            hour: 'numeric',
            minute: '2-digit',
          })
        )
  }`;
}

function timerLabel(seconds) {
  const known = TIMER_CHOICES.find(([v]) => v === seconds);
  if (known) {
    return known[1];
  }
  if (seconds % 86400 === 0) {
    return `${seconds / 86400} days`;
  }
  if (seconds % 3600 === 0) {
    return `${seconds / 3600} hours`;
  }
  if (seconds % 60 === 0) {
    return `${seconds / 60} minutes`;
  }
  return `${seconds} seconds`;
}

// page: null for the main menu, or 'mute' / 'timer'.
function openChatMenu(conversationId, anchor, page = null) {
  const c = conversations.get(conversationId);
  if (!c) {
    return;
  }
  closePopovers();
  const menu = $('more-menu');
  const items = [];
  const add = (iconName, label, action, { keepOpen = false } = {}) => {
    const item = el('button', 'menu-item');
    item.type = 'button';
    item.setAttribute('role', 'menuitem');
    item.append(
      iconName ? icon(iconName) : el('span', 'icon'),
      el('span', '', label)
    );
    item.addEventListener('click', ev => {
      ev.stopPropagation();
      if (!keepOpen) {
        closePopovers();
      }
      action();
    });
    items.push(item);
  };
  const set = change => changeConversation(c.id, change);

  if (!canManageChats()) {
    items.push(
      el(
        'span',
        'menu-empty',
        'Allow this page to manage chats in Signal to use this menu.'
      )
    );
  } else if (page === 'mute') {
    add('back', 'Back', () => openChatMenu(conversationId, anchor), {
      keepOpen: true,
    });
    items.push(el('div', 'menu-separator'));
    if (c.muted) {
      add('bell', 'Unmute', () => set({ action: 'unmute' }));
    }
    for (const [durationMs, label] of MUTE_CHOICES) {
      add(null, label, () => set({ action: 'mute', durationMs }));
    }
  } else if (page === 'timer') {
    add('back', 'Back', () => openChatMenu(conversationId, anchor), {
      keepOpen: true,
    });
    items.push(el('div', 'menu-separator'));
    const choices = TIMER_CHOICES.some(([v]) => v === c.disappearingSeconds)
      ? TIMER_CHOICES
      : [
          ...TIMER_CHOICES,
          [c.disappearingSeconds, timerLabel(c.disappearingSeconds)],
        ];
    for (const [seconds, label] of choices) {
      add(seconds === c.disappearingSeconds ? 'check' : null, label, () =>
        set({ action: 'disappearingMessages', seconds })
      );
    }
  } else {
    const blocked = c.blocked;
    if ($('details').hidden) {
      add('note', c.type === 'group' ? 'Group details' : 'About', () =>
        openDetails(c.id)
      );
      add('search', 'Search in chat', () => startChatSearch(c.id));
      add('media', 'All media', () => openGallery(c.id));
      add('star', 'Starred messages', () => openStarred(c.id));
      items.push(el('div', 'menu-separator'));
    }
    if (!blocked && !c.messageRequestPending) {
      if (!c.noteToSelf && c.canChangeTimer) {
        add(
          'timer',
          `Disappearing messages: ${timerLabel(c.disappearingSeconds)}`,
          () => openChatMenu(conversationId, anchor, 'timer'),
          { keepOpen: true }
        );
      }
      add(
        'bell',
        c.muted ? (mutedUntilText(c) ?? 'Muted') : 'Mute notifications',
        () => openChatMenu(conversationId, anchor, 'mute'),
        { keepOpen: true }
      );
      if (!c.archived) {
        add(
          c.pinned ? 'unpin' : 'pin',
          c.pinned ? 'Unpin chat' : 'Pin chat',
          () => set({ action: 'pin', value: !c.pinned })
        );
      }
      if (!isUnread(c)) {
        add('unread', 'Mark as unread', () => {
          set({ action: 'markUnread' });
          if (c.id === selectedId) {
            // Signal leaves the chat when you mark it unread.
            closeConversation();
          }
        });
      }
      add('archive', c.archived ? 'Unarchive' : 'Archive', () => {
        set({ action: 'archive', value: !c.archived });
        if (!c.archived && c.id === selectedId) {
          closeConversation();
        }
      });
      items.push(el('div', 'menu-separator'));
    }
    if (c.messageRequestPending && !blocked) {
      add('check', 'Accept', () => set({ action: 'accept' }));
    }
    if (!c.noteToSelf) {
      add('block', blocked ? 'Unblock' : 'Block', () =>
        confirmBlock(c, !blocked)
      );
    }
    if (c.type === 'direct' && !c.noteToSelf) {
      add('person-remove', 'Remove contact', () => confirmRemoveContact(c));
    }
    add('trash', 'Delete chat', () => confirmDelete(c));
  }
  // The page's own (decision F55): works without chat management.
  items.push(el('div', 'menu-separator'));
  const saving = savesMedia(c);
  add(
    'media',
    saving ? 'Stop saving media to Immich' : 'Save media to Immich',
    () => setChatAutoSave(c, !saving)
  );
  add(
    'eye',
    viewPrefs.blurChats.includes(c.id)
      ? 'Stop blurring media here'
      : 'Blur media until clicked',
    () => toggleChatBlur(c.id)
  );
  // Backchannel Android's chat tools (decision F82).
  add('clock', 'Jump to date…', () => openJumpToDate(c));
  if (c.type === 'group') {
    add('search', 'Messages from…', () => openMessagesFrom(c));
  }
  add('download', 'Export chat…', () => openExportChat(c));
  menu.replaceChildren(...items);
  placePopover(menu, anchor);
}

// Signal's Remove (decision F55): they leave your contact lists and stop
// getting your profile. The chat stays; messaging them again restores them.
async function confirmRemoveContact(c) {
  if (
    !window.confirm(
      `Remove ${displayTitle(c)}? You won't see them when you search, and they won't get your profile. Your chat stays, and messaging them again adds them back.`
    )
  ) {
    return;
  }
  await changeConversation(c.id, { action: 'remove' });
}

function confirmBlock(c, block) {
  const group = c.type === 'group';
  const text = block
    ? group
      ? `Block and leave ${displayTitle(c)}? You will no longer receive messages or updates from this group and members won't be able to add you to this group again.`
      : `Block ${displayTitle(c)}? Blocked people won't be able to call you or send you messages.`
    : group
      ? `Unblock ${displayTitle(c)}? Group members will be able to add you to this group again.`
      : `Unblock ${displayTitle(c)}? You will be able to message and call each other.`;
  if (!confirm(text)) {
    return false;
  }
  return changeConversation(c.id, { action: block ? 'block' : 'accept' });
}

function confirmDelete(c) {
  const text =
    c.type === 'group'
      ? 'Delete chat? All messages in this chat will be deleted from all your devices. You will still be a member of this group.'
      : 'Delete chat? All messages in this chat will be deleted from all your devices.';
  if (!confirm(text)) {
    return;
  }
  changeConversation(c.id, { action: 'delete' }).then(ok => {
    if (ok && c.id === selectedId) {
      closeConversation();
    }
  });
}

// Back to no chat open, as Signal after archiving or deleting one.
// Set when a note arrives while Note to Self is open (F52).
let noteToSelfPending = false;

function markNoteToSelfUnread(conversationId) {
  api('api/conversation', {
    conversationId,
    change: { action: 'markUnread' },
  }).catch(() => {});
}

function leavingConversation() {
  if (noteToSelfPending && conversations.get(selectedId)?.noteToSelf) {
    markNoteToSelfUnread(selectedId);
  }
  noteToSelfPending = false;
}

// Closing the page while in Note to Self counts as leaving it.
window.addEventListener('pagehide', () => {
  if (noteToSelfPending && conversations.get(selectedId)?.noteToSelf) {
    fetch('api/conversation', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        conversationId: selectedId,
        change: { action: 'markUnread' },
      }),
      keepalive: true,
    }).catch(() => {});
    noteToSelfPending = false;
  }
});

function closeConversation() {
  leavingConversation();
  if (recording) {
    cancelRecording();
  }
  selectedId = null;
  messages = new Map();
  nextCursor = null;
  newerCursor = null;
  unreadLine = null;
  unreadLineEl = null;
  closePopovers();
  cancelReply();
  $('chat-head').hidden = true;
  $('to-newest').hidden = true;
  $('messages').hidden = true;
  $('composer').hidden = true;
  $('request-bar').hidden = true;
  $('empty').hidden = false;
  $('message-list').replaceChildren();
  renderConversations();
  renderTitle();
}

// Signal's bar under a message request or blocked chat.
function renderRequestBar() {
  const bar = $('request-bar');
  const c = conversations.get(selectedId);
  if (!c || c.noteToSelf || !(c.blocked || c.messageRequestPending)) {
    bar.hidden = true;
    $('composer').hidden = !c;
    return;
  }
  // As Signal: the bar replaces the composer until the request is answered.
  $('composer').hidden = true;
  const button = (label, cls, action) => {
    const b = el('button', `request-button ${cls}`, label);
    b.type = 'button';
    b.disabled = !canManageChats();
    b.addEventListener('click', action);
    return b;
  };
  const text = c.blocked
    ? c.type === 'group'
      ? 'You blocked this group.'
      : `You blocked ${displayTitle(c)}.`
    : c.type === 'group'
      ? `Do you want to join this group? They won't know you've seen their messages until you accept.`
      : `Let ${displayTitle(c)} message you and share your name and photo with them? They won't know you've seen their messages until you accept.`;
  const actions = el('div', 'request-actions');
  if (c.blocked) {
    actions.append(
      button('Delete', '', () => confirmDelete(c)),
      button('Unblock', 'primary', () => confirmBlock(c, false))
    );
  } else {
    actions.append(
      button('Block', '', () => confirmBlock(c, true)),
      button('Delete', '', () => confirmDelete(c)),
      button('Accept', 'primary', () =>
        changeConversation(c.id, { action: 'accept' })
      )
    );
  }
  bar.replaceChildren(el('p', 'request-text', text), actions);
  bar.hidden = false;
}

// --- reply privately links (decision F23) ----------------------------------

function addPrivateLink(link) {
  privateLinks.byGroupMessage.set(link.groupMessageId, link);
  privateLinks.byReply.set(link.replyMessageId, link);
}

async function loadPrivateLinks(conversationId) {
  try {
    const { links } = await api(
      `api/privateReplies?${new URLSearchParams({ conversationId })}`
    );
    if (conversationId === selectedId) {
      links.forEach(addPrivateLink);
    }
  } catch {
    // Without links the replies still show, as in Signal.
  }
}

// Under a group message you answered privately: a link to that reply.
function renderPrivateLink(m) {
  const link = privateLinks.byGroupMessage.get(m.id);
  if (!link) {
    return null;
  }
  const b = el('button', 'private-link', 'You replied privately');
  b.type = 'button';
  b.addEventListener('click', ev => {
    ev.stopPropagation();
    jumpToMessage({
      conversationId: link.dmConversationId,
      id: link.replyMessageId,
    });
  });
  return b;
}

// --- chat details (Signal's chat details and About pages) ---

let detailsFor = null;
// The details last shown, and whether the group's edit form is open.
let detailsData = null;
let detailsEditing = false;

function detailRow(iconName, label, sub) {
  const row = el('div', 'detail-row');
  row.append(iconName ? icon(iconName) : el('span', 'icon'));
  const text = el('div', 'detail-text');
  text.append(el('div', 'detail-label', label));
  if (sub) {
    text.append(el('div', 'detail-sub', sub));
  }
  row.append(text);
  return row;
}

// People opened from a group (their photo or name) who have no chat in the
// list yet: id -> a stand-in chat for the details dialog.
const people = new Map();

// As Signal's contact card from a group: their About, and Message.
function openPerson(conversationId, author) {
  if (!conversations.has(conversationId)) {
    people.set(conversationId, {
      id: conversationId,
      type: 'direct',
      title: author?.title ?? 'Someone',
      avatarColor: author?.avatarColor ?? null,
      avatarVersion: author?.avatarVersion ?? null,
    });
  }
  openDetails(conversationId);
}

async function openDetails(conversationId, { refresh = false } = {}) {
  const c = conversations.get(conversationId) ?? people.get(conversationId);
  if (!c) {
    return;
  }
  closePopovers();
  if (refresh && (detailsFor !== conversationId || $('details').hidden)) {
    return;
  }
  if (!refresh) {
    detailsEditing = false;
  }
  detailsFor = conversationId;
  $('details-title').textContent =
    c.type === 'group'
      ? 'Group details'
      : c.noteToSelf
        ? 'Note to Self'
        : 'About';
  const body = $('details-body');
  if (!refresh) {
    body.replaceChildren(el('p', 'setting-note', 'Loading…'));
  }
  $('details').hidden = false;
  if (!capabilities.includes('contacts.read')) {
    renderDetails(c, null);
    return;
  }
  try {
    const { details } = await api(
      `api/details?${new URLSearchParams({ conversationId })}`
    );
    if (detailsFor === conversationId) {
      renderDetails(c, details);
    }
  } catch (error) {
    if (detailsFor === conversationId) {
      body.replaceChildren(
        el(
          'p',
          'setting-note',
          `Couldn't load details (${error.code ?? error.message}).`
        )
      );
    }
  }
}

function renderDetails(c, d) {
  detailsData = d;
  const body = $('details-body');
  if (d?.type === 'group' && detailsEditing) {
    body.replaceChildren(groupEditForm(c, d));
    return;
  }
  if (d?.type === 'direct' && detailsEditing) {
    body.replaceChildren(nicknameForm(c, d));
    return;
  }
  const scroll = body.scrollTop;
  const head = el('div', 'details-head');
  head.append(
    conversationAvatar(c, 80),
    el('h2', 'details-name', displayTitle(c))
  );
  const rows = [];
  let memberRows = [];
  if (!d) {
    rows.push(
      el(
        'p',
        'setting-note',
        'Allow this page to see chat details in Signal to show them here.'
      )
    );
  } else if (d.type === 'direct') {
    if (d.nickname) {
      rows.push(detailRow('note', d.nickname, 'Nickname'));
    }
    if (d.profileName && d.profileName !== displayTitle(c)) {
      rows.push(detailRow('note', d.profileName, 'Profile name'));
    }
    if (d.about) {
      rows.push(detailRow('edit', d.about));
    }
    if (d.verified) {
      rows.push(detailRow('check', 'Verified'));
    }
    if (d.systemContact) {
      rows.push(detailRow('group', 'In your system contacts'));
    }
    if (d.phoneNumber) {
      rows.push(detailRow('note', d.phoneNumber, 'Phone number'));
    }
    if (d.username) {
      rows.push(detailRow('note', d.username, 'Username'));
    }
    if (d.sharedGroups.length > 0) {
      const names = d.sharedGroups.slice(0, 3).join(', ');
      const more = d.sharedGroups.length - 3;
      rows.push(
        detailRow(
          'group',
          more > 0
            ? `Member of ${names} and ${more} more`
            : `Member of ${names}`
        )
      );
    } else if (!c.noteToSelf) {
      rows.push(detailRow('group', 'No groups in common'));
    }
    if (d.note) {
      rows.push(detailRow('note', d.note, 'Note'));
    }
    if (canManageChats() && !c.noteToSelf) {
      // Signal's "Nickname" (decision F46): your own name for them, synced
      // to your phone, with your own photo (F44) the web's way to link
      // someone to a contact.
      const actions = el('div', 'details-actions');
      const edit = el(
        'button',
        'setting-button',
        d.nickname || d.note ? 'Edit nickname and note' : 'Add nickname'
      );
      edit.type = 'button';
      edit.addEventListener('click', () => {
        detailsEditing = true;
        renderDetails(c, d);
      });
      actions.append(edit);
      rows.push(actions);
    }
    rows.push(...photoRows(c, d));
  } else {
    const groupRows = groupDetailRows(c, d);
    rows.push(...groupRows);
    memberRows = groupRows.members;
  }
  if (c.type === 'direct' && !c.noteToSelf && c.id !== selectedId) {
    const message = el('button', 'setting-button primary', 'Message');
    message.type = 'button';
    message.addEventListener('click', () => {
      closeDetails();
      openContact(c.id);
    });
    rows.push(el('div', 'details-actions'));
    rows.at(-1).append(message);
  }
  if (c.type === 'direct' && !c.noteToSelf) {
    // Signal's "View safety number" (decision F81).
    const safety = detailRow('check', 'View safety number');
    safety.classList.add('clickable');
    safety.addEventListener('click', () => openSafetyNumber(c));
    rows.push(safety);
  }
  if (conversations.has(c.id)) {
    const media = detailRow('media', 'All media');
    media.classList.add('clickable');
    media.addEventListener('click', () => openGallery(c.id));
    rows.push(media);
  }
  if (conversations.has(c.id) && (!c.noteToSelf || canManageChats())) {
    const options = el('button', 'setting-button', 'Chat options');
    options.type = 'button';
    options.addEventListener('click', ev => {
      ev.stopPropagation();
      openChatMenu(c.id, options);
    });
    if (!rows.at(-1)?.classList.contains('details-actions')) {
      rows.push(el('div', 'details-actions'));
    }
    rows.at(-1).append(options);
    const ownBg = el('button', 'setting-button', 'Chat background…');
    ownBg.type = 'button';
    ownBg.title = 'Only you see it, on every Backchannel page';
    ownBg.addEventListener('click', () => pickChatBackground(c.id));
    rows.at(-1).append(ownBg);
    if (immichConnected) {
      const fromImmich = el(
        'button',
        'setting-button',
        'Background from Immich…'
      );
      fromImmich.type = 'button';
      fromImmich.addEventListener('click', () =>
        pickChatBackgroundFromImmich(c.id)
      );
      rows.at(-1).append(fromImmich);
    }
    if (chatBackgroundVersions[c.id]) {
      const ownRemove = el(
        'button',
        'setting-button',
        'Remove chat background'
      );
      ownRemove.type = 'button';
      ownRemove.addEventListener('click', () =>
        changeChatBackground(c.id, null)
      );
      rows.at(-1).append(ownRemove);
    }
    if (d?.type === 'group' && d.areWeAdmin && canSend()) {
      const bgButton = el('button', 'setting-button', 'Group background…');
      bgButton.type = 'button';
      bgButton.title = 'Members using Backchannel see it behind the chat';
      bgButton.addEventListener('click', () => pickGroupBackground(c.id));
      rows.at(-1).append(bgButton);
      if (groupBackgrounds[c.id]) {
        const bgRemove = el('button', 'setting-button', 'Remove background');
        bgRemove.type = 'button';
        bgRemove.addEventListener('click', () =>
          sendGroupBackground(c.id, null)
        );
        rows.at(-1).append(bgRemove);
      }
    }
  }
  rows.push(...memberRows);
  if (
    conversations.has(c.id) &&
    d?.type === 'group' &&
    d.members.some(m => m.me)
  ) {
    const leave = el('button', 'setting-button danger', 'Leave group');
    leave.type = 'button';
    leave.addEventListener('click', () => confirmLeave(c, d));
    rows.push(el('div', 'details-actions'));
    rows.at(-1).append(leave);
  }
  body.replaceChildren(head, ...rows);
  body.scrollTop = scroll;
}

// --- chat photos and importing contacts (decision F36) ---------------------

// Signal's Settings > Chats > "Import contacts": the phone sends its
// contacts again, with the photos from its address book. Resolves to
// whether it worked.
async function importContacts(button) {
  const label = button.textContent;
  button.disabled = true;
  button.textContent = 'Importing…';
  try {
    await api('api/contacts/sync', {});
    toast("Imported your phone's contacts and their photos.");
    return true;
  } catch (error) {
    toast(
      error.code === 'PRECONDITION_FAILED'
        ? 'Only a linked Signal can import contacts from the phone.'
        : "Couldn't import. Make sure Signal on your phone is online and allowed to see your contacts."
    );
    return false;
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
}

function refreshDetailsSoon(conversationId) {
  openDetails(conversationId, { refresh: true });
  // Again once the chat's new photo has arrived.
  setTimeout(() => openDetails(conversationId, { refresh: true }), 1500);
}

function photoRows(c, d) {
  const p = d.photo;
  if (!p) {
    return [];
  }
  const rows = [
    detailRow(
      'media',
      p.shown === 'contact'
        ? "From your phone's contacts"
        : p.shown === 'profile'
          ? 'Their Signal profile photo'
          : "No photo in your phone's contacts or their Signal profile",
      'Photo'
    ),
  ];
  const actions = el('div', 'details-actions');
  if (canManageChats() && p.contact && p.profile) {
    const select = settingSelect(
      p.choice === 'profile' ? 'profile' : 'auto',
      [
        ['auto', 'Phone contact (default)'],
        ['profile', 'Signal profile'],
      ],
      async value => {
        select.disabled = true;
        try {
          await api('api/conversation', {
            conversationId: c.id,
            change: { action: 'photoSource', value },
          });
        } catch (error) {
          toast(`Not changed (${error.code ?? error.message}).`);
        }
        refreshDetailsSoon(c.id);
      }
    );
    select.setAttribute('aria-label', 'Which photo to show');
    actions.append(select);
  }
  if (c.type !== 'group' && !c.noteToSelf) {
    const pick = el(
      'button',
      'setting-button',
      customPhotoVersions[c.id]
        ? 'Change your photo for them'
        : 'Set your own photo'
    );
    pick.type = 'button';
    pick.title =
      "Only you see it. It beats their profile photo and your phone's.";
    pick.addEventListener('click', () => pickCustomPhoto(c.id, pick));
    actions.append(pick);
    if (customPhotoVersions[c.id]) {
      const clear = el('button', 'setting-button', 'Remove your photo');
      clear.type = 'button';
      clear.addEventListener('click', () =>
        changeCustomPhoto(c.id, null, clear)
      );
      actions.append(clear);
    }
  }
  if (canManageSettings()) {
    const sync = el('button', 'setting-button', 'Import photos from phone');
    sync.type = 'button';
    sync.addEventListener('click', async () => {
      if (await importContacts(sync)) {
        refreshDetailsSoon(c.id);
      }
    });
    actions.append(sync);
  }
  if (actions.childElementCount > 0) {
    rows.push(actions);
  }
  return rows;
}

// --- group management (Signal's group details page) -------------------------

function canManageGroups() {
  return capabilities.includes('groups.manage');
}

const GROUP_ERRORS = {
  PERMISSION_DENIED: 'Only admins can do that.',
  NOT_FOUND: "That person isn't in this group anymore.",
};

async function changeGroup(conversationId, change, { done } = {}) {
  try {
    await api('api/group', { conversationId, change });
  } catch (error) {
    toast(
      GROUP_ERRORS[error.code] ??
        (error.code === 'PRECONDITION_FAILED' && change.action === 'leave'
          ? 'Make someone else an admin before you leave.'
          : `Not changed (${error.code ?? error.message}).`)
    );
    openDetails(conversationId, { refresh: true });
    return false;
  }
  if (done) {
    toast(done);
  }
  openDetails(conversationId, { refresh: true });
  return true;
}

function personTitle(author, conversationId, fallback = 'Someone') {
  return (author ?? authorOf(conversationId))?.title ?? fallback;
}

function groupButton(label, onClick, className = '') {
  const b = el('button', `setting-button small ${className}`.trim(), label);
  b.type = 'button';
  b.addEventListener('click', ev => {
    ev.stopPropagation();
    onClick(b);
  });
  return b;
}

function groupDetailRows(c, d) {
  const rows = [];
  const manage = canManageGroups();
  if (d.description) {
    rows.push(el('p', 'details-description', d.description));
  }
  if (manage && d.canEditGroupInfo) {
    const edit = detailRow('edit', 'Edit group', 'Name, description and photo');
    edit.classList.add('clickable');
    edit.addEventListener('click', () => {
      detailsEditing = true;
      renderDetails(c, d);
    });
    rows.push(edit);
  }

  // Mike (2026-12-18): the member list goes last, below every option, so a
  // big group needs no long scroll to reach them; renderDetails puts it
  // after the chat's actions, with only Leave group under it.
  const members = [];
  members.push(
    el(
      'div',
      'setting-heading',
      `${d.members.length} member${d.members.length === 1 ? '' : 's'}`
    )
  );
  if (manage && d.canAddMembers) {
    const add = detailRow('group', 'Add members');
    add.classList.add('clickable');
    add.addEventListener('click', () => openAddMembers(c, d));
    members.push(add);
  }
  for (const m of d.members) {
    const row = el('div', 'member-row');
    const who = m.author ?? authorOf(m.conversationId) ?? { title: 'Someone' };
    const text = el('div', 'detail-text');
    text.append(el('div', 'detail-label', m.me ? 'You' : who.title));
    if (who.label?.text) {
      text.append(el('div', 'detail-sub', who.label.text));
    }
    row.append(avatar(m.conversationId, who, 36), text);
    if (m.admin) {
      row.append(el('span', 'member-admin', 'Admin'));
    }
    if (manage && d.areWeAdmin && !m.me) {
      row.classList.add('clickable');
      row.title = `Manage ${who.title}`;
      row.addEventListener('click', ev => {
        ev.stopPropagation();
        openMemberMenu(c, m, who, row);
      });
    }
    members.push(row);
  }

  rows.push(...groupRequestRows(c, d, manage));

  if (manage && d.areWeAdmin) {
    rows.push(el('div', 'setting-heading', 'Group link'));
    rows.push(
      settingRow(
        'Group link',
        'Anyone with the link can see the group name and photo and ask to join.',
        settingSwitch(d.groupLinkEnabled, on =>
          changeGroup(c.id, { action: 'groupLink', enabled: on })
        )
      )
    );
    if (d.groupLinkEnabled) {
      if (d.groupLink) {
        const link = detailRow('copy', 'Copy link', d.groupLink);
        link.classList.add('clickable');
        link.addEventListener('click', () => copyText(d.groupLink));
        rows.push(link);
      }
      rows.push(
        settingRow(
          'Approve new members',
          'Require an admin to approve new members joining with the link.',
          settingSwitch(d.groupLinkApproval, on =>
            changeGroup(c.id, { action: 'groupLinkApproval', required: on })
          )
        )
      );
      const reset = detailRow('timer', 'Reset link');
      reset.classList.add('clickable');
      reset.addEventListener('click', () => {
        if (
          confirm(
            "Reset group link? People won't be able to join the group with the current link."
          )
        ) {
          changeGroup(
            c.id,
            { action: 'resetGroupLink' },
            { done: 'Link reset.' }
          );
        }
      });
      rows.push(reset);
    }

    rows.push(el('div', 'setting-heading', 'Permissions'));
    const who = [
      ['all', 'All members'],
      ['admins', 'Only admins'],
    ];
    rows.push(
      settingRow(
        'Add members',
        'Who can add new members to this group.',
        settingSelect(d.addMembersAccess, who, v =>
          changeGroup(c.id, { action: 'permissions', addMembers: v })
        )
      ),
      settingRow(
        'Edit group info',
        "Who can change this group's name, photo, description and disappearing messages timer.",
        settingSelect(d.editInfoAccess, who, v =>
          changeGroup(c.id, { action: 'permissions', editInfo: v })
        )
      )
    );
    if (d.canAnnounce) {
      rows.push(
        settingRow(
          'Send messages',
          'Who can send messages and start calls.',
          settingSelect(d.sendMessagesAccess, who, v =>
            changeGroup(c.id, { action: 'permissions', sendMessages: v })
          )
        )
      );
    }
  }
  rows.members = members;
  return rows;
}

function groupRequestRows(c, d, manage) {
  const rows = [];
  const canAct = manage && d.areWeAdmin;
  if (d.requests.length > 0) {
    rows.push(el('div', 'setting-heading', 'Requests to join'));
    for (const r of d.requests) {
      const name = personTitle(r.author, r.conversationId);
      const row = el('div', 'member-row');
      const text = el('div', 'detail-text');
      text.append(el('div', 'detail-label', name));
      row.append(
        avatar(r.conversationId, r.author ?? { title: name }, 36),
        text
      );
      if (canAct) {
        row.append(
          groupButton('Deny', () => {
            if (confirm(`Deny the request from ${name}?`)) {
              changeGroup(c.id, {
                action: 'denyRequest',
                memberId: r.conversationId,
              });
            }
          }),
          groupButton(
            'Approve',
            () => {
              if (confirm(`Add ${name} to the group?`)) {
                changeGroup(
                  c.id,
                  { action: 'approveRequest', memberId: r.conversationId },
                  { done: `${name} added.` }
                );
              }
            },
            'primary'
          )
        );
      }
      rows.push(row);
    }
  } else if (d.requestingCount > 0) {
    rows.push(
      el(
        'p',
        'setting-note',
        `${d.requestingCount} asking to join through the group link.`
      )
    );
  }

  if (d.invites.length > 0) {
    rows.push(el('div', 'setting-heading', 'Invited'));
    const mine = d.invites.filter(i => i.invitedByMe);
    for (const i of mine) {
      const name = personTitle(i.author, i.conversationId);
      const row = el('div', 'member-row');
      const text = el('div', 'detail-text');
      text.append(
        el('div', 'detail-label', name),
        el('div', 'detail-sub', 'Invited by you')
      );
      row.append(
        avatar(i.conversationId, i.author ?? { title: name }, 36),
        text
      );
      if (manage) {
        row.append(
          groupButton('Revoke', () => {
            if (confirm(`Revoke the invitation to ${name}?`)) {
              changeGroup(c.id, {
                action: 'revokeInvites',
                memberIds: [i.conversationId],
              });
            }
          })
        );
      }
      rows.push(row);
    }
    // As Signal: others' invites only as a count per inviter.
    const byInviter = new Map();
    for (const i of d.invites.filter(x => !x.invitedByMe)) {
      const key = i.invitedBy?.title ?? 'Someone';
      byInviter.set(key, [...(byInviter.get(key) ?? []), i]);
    }
    for (const [inviter, invites] of byInviter) {
      const row = el('div', 'member-row');
      const text = el('div', 'detail-text');
      text.append(
        el('div', 'detail-label', inviter),
        el(
          'div',
          'detail-sub',
          `Invited ${invites.length} ${invites.length === 1 ? 'person' : 'people'}`
        )
      );
      row.append(
        avatar(
          `inviter:${inviter}`,
          invites[0].invitedBy ?? { title: inviter },
          36
        ),
        text
      );
      if (canAct) {
        row.append(
          groupButton('Revoke', () => {
            if (
              confirm(
                `Revoke ${invites.length === 1 ? 'the invitation' : `${invites.length} invitations`} sent by ${inviter}?`
              )
            ) {
              changeGroup(c.id, {
                action: 'revokeInvites',
                memberIds: invites.map(x => x.conversationId),
              });
            }
          })
        );
      }
      rows.push(row);
    }
  }
  return rows;
}

function openMemberMenu(c, m, who, anchor) {
  closePopovers();
  const menu = $('more-menu');
  const items = [];
  const add = (iconName, label, action) => {
    const item = el('button', 'menu-item');
    item.type = 'button';
    item.setAttribute('role', 'menuitem');
    item.append(icon(iconName), el('span', '', label));
    item.addEventListener('click', ev => {
      ev.stopPropagation();
      closePopovers();
      action();
    });
    items.push(item);
  };
  if (conversations.has(m.conversationId)) {
    add('reply', 'Message', () => {
      closeDetails();
      selectConversation(m.conversationId);
    });
  }
  add('check', m.admin ? 'Remove as admin' : 'Make admin', () => {
    const text = m.admin
      ? `Remove ${who.title} as group admin?`
      : `Make ${who.title} a group admin? They'll be able to edit this group and its members.`;
    if (confirm(text)) {
      changeGroup(c.id, {
        action: 'setAdmin',
        memberId: m.conversationId,
        admin: !m.admin,
      });
    }
  });
  add('trash', 'Remove from group', () => {
    if (confirm(`Remove ${who.title} from ${displayTitle(c)}?`)) {
      changeGroup(
        c.id,
        { action: 'removeMember', memberId: m.conversationId },
        { done: `${who.title} removed.` }
      );
    }
  });
  menu.replaceChildren(...items);
  placePopover(menu, anchor);
}

function confirmLeave(c, d) {
  if (!canManageGroups()) {
    toast('Allow this page to change groups in Signal to use this.');
    return;
  }
  if (!d.canLeave) {
    toast('Before you leave, choose at least one new admin for this group.');
    return;
  }
  if (
    !confirm(
      'Leave group? You will no longer be able to send or receive messages in this group.'
    )
  ) {
    return;
  }
  changeGroup(c.id, { action: 'leave' }, { done: 'You left the group.' });
}

// Signal's "Edit group" dialog: name, description and photo.
function groupEditForm(c, d) {
  const form = el('form', 'group-edit');
  let photo = null;
  let photoUrl = null;
  let removePhoto = false;
  const photoButton = el('button', 'group-photo-button');
  photoButton.type = 'button';
  photoButton.title = 'Change photo';
  const showPhoto = () => {
    if (photoUrl) {
      const img = el('img');
      img.src = photoUrl;
      img.alt = '';
      photoButton.replaceChildren(img);
    } else if (removePhoto) {
      photoButton.replaceChildren(icon('group'));
    } else {
      photoButton.replaceChildren(conversationAvatar(c, 80));
    }
  };
  showPhoto();
  photoButton.addEventListener('click', () => {
    const input = el('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.addEventListener('change', async () => {
      const [file] = input.files;
      if (!file) {
        return;
      }
      try {
        photo = await squarePhoto(file);
      } catch {
        toast("That file isn't a picture this browser can read.");
        return;
      }
      if (photoUrl) {
        URL.revokeObjectURL(photoUrl);
      }
      photoUrl = URL.createObjectURL(photo);
      removePhoto = false;
      showPhoto();
    });
    input.click();
  });
  const removeButton = el('button', 'setting-button small', 'Remove photo');
  removeButton.type = 'button';
  removeButton.hidden = !c.avatarVersion;
  removeButton.addEventListener('click', () => {
    if (photoUrl) {
      URL.revokeObjectURL(photoUrl);
    }
    photo = null;
    photoUrl = null;
    removePhoto = true;
    removeButton.hidden = true;
    showPhoto();
  });

  const name = el('input', 'setting-input');
  name.type = 'text';
  name.placeholder = 'Group name (required)';
  name.value = d.title ?? displayTitle(c);
  const description = el('textarea', 'setting-input');
  description.placeholder = 'Group description';
  description.rows = 3;
  description.value = d.description ?? '';
  const count = el('span', 'sub');
  const save = el('button', 'setting-button primary', 'Save');
  save.type = 'submit';
  const cancel = el('button', 'setting-button', 'Cancel');
  cancel.type = 'button';
  cancel.addEventListener('click', () => {
    detailsEditing = false;
    if (photoUrl) {
      URL.revokeObjectURL(photoUrl);
    }
    renderDetails(c, d);
  });
  const length = value => [...segmenter.segment(value.trim())].length;
  const update = () => {
    const n = length(name.value);
    const desc = length(description.value);
    // Signal's limits for a group name and description.
    count.textContent = `${n}/32`;
    save.disabled = n === 0 || n > 32 || desc > 480;
  };
  name.addEventListener('input', update);
  description.addEventListener('input', update);
  update();
  form.addEventListener('submit', async ev => {
    ev.preventDefault();
    if (save.disabled) {
      return;
    }
    save.disabled = true;
    const info = {
      conversationId: c.id,
      name: name.value.trim(),
      description: description.value.trim(),
      ...(photo ? { photo: 'set' } : removePhoto ? { photo: 'remove' } : {}),
    };
    try {
      const res = await fetch(
        `api/groupInfo?${new URLSearchParams({ info: JSON.stringify(info) })}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: photo ?? new Blob([]),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.error) {
        throw Object.assign(new Error(`HTTP ${res.status}`), {
          code: data.error?.code,
        });
      }
    } catch (error) {
      toast(
        GROUP_ERRORS[error.code] ??
          `Not saved (${error.code ?? error.message}).`
      );
      update();
      return;
    }
    if (photoUrl) {
      URL.revokeObjectURL(photoUrl);
    }
    detailsEditing = false;
    toast('Group updated.');
    openDetails(c.id, { refresh: true });
  });
  const photoRow = el('div', 'group-edit-photo');
  photoRow.append(photoButton, removeButton);
  const foot = el('div', 'details-actions');
  foot.append(count, cancel, save);
  form.append(photoRow, name, description, foot);
  setTimeout(() => name.focus());
  return form;
}

// As Signal's EditNicknameAndNoteModal: first and last name, 26 characters
// each, and a note of 240. Only you see them; they sync to your devices.
function nicknameForm(c, d) {
  const form = el('form', 'group-edit');
  const field = (placeholder, value, max) => {
    const input = el('input', 'setting-input');
    input.type = 'text';
    input.placeholder = placeholder;
    input.value = value ?? '';
    input.dataset.max = String(max);
    return input;
  };
  const given = field('First name', d.nicknameGivenName, 26);
  const family = field('Last name', d.nicknameFamilyName, 26);
  const note = el('textarea', 'setting-input');
  note.placeholder = 'Note';
  note.rows = 3;
  note.value = d.note ?? '';
  note.dataset.max = '240';
  const hint = el(
    'p',
    'setting-note',
    'Only you see a nickname and note. They replace the name Signal shows for this person on all your devices.'
  );
  const save = el('button', 'setting-button primary', 'Save');
  save.type = 'submit';
  const cancel = el('button', 'setting-button', 'Cancel');
  cancel.type = 'button';
  cancel.addEventListener('click', () => {
    detailsEditing = false;
    renderDetails(c, d);
  });
  const fields = [given, family, note];
  const length = value => [...segmenter.segment(value.trim())].length;
  const update = () => {
    save.disabled = fields.some(f => length(f.value) > Number(f.dataset.max));
  };
  fields.forEach(f => f.addEventListener('input', update));
  update();
  form.addEventListener('submit', async ev => {
    ev.preventDefault();
    if (save.disabled) {
      return;
    }
    save.disabled = true;
    try {
      await api('api/conversation', {
        conversationId: c.id,
        change: {
          action: 'nickname',
          givenName: given.value.trim(),
          familyName: family.value.trim(),
          note: note.value.trim(),
        },
      });
    } catch (error) {
      toast(`Not saved (${error.code ?? error.message}).`);
      update();
      return;
    }
    detailsEditing = false;
    openDetails(c.id, { refresh: true });
  });
  const foot = el('div', 'details-actions');
  foot.append(cancel, save);
  form.append(given, family, note, hint, foot);
  setTimeout(() => given.focus());
  return form;
}

function closeDetails() {
  detailsFor = null;
  $('details').hidden = true;
}

function archivedHead() {
  const li = el('li', 'archived-head');
  const back = el('button', 'icon-button', '');
  back.type = 'button';
  back.title = 'Back';
  back.setAttribute('aria-label', 'Back');
  back.append(icon('back'));
  back.addEventListener('click', () => {
    showArchived = false;
    renderConversations();
  });
  li.append(back, el('span', '', 'Archived chats'));
  return li;
}

function archivedLink(count) {
  const li = el('li', 'archived-link');
  const b = el('button', '', `Archived chats (${count})`);
  b.type = 'button';
  b.addEventListener('click', () => {
    showArchived = true;
    renderConversations();
    $('conversations').scrollTop = 0;
  });
  li.append(b);
  return li;
}

function renderChatHeader() {
  const c = conversations.get(selectedId);
  $('chat-title').textContent = c ? displayTitle(c) : '';
  $('chat-avatar').replaceChildren(...(c ? [conversationAvatar(c, 36)] : []));
  const sub = [];
  if (c?.type === 'group' && c.memberCount) {
    sub.push(`${c.memberCount} members`);
  }
  if (c?.muted) {
    sub.push(mutedUntilText(c)?.toLowerCase() ?? 'muted');
  }
  if (c?.disappearingSeconds) {
    sub.push(`disappearing: ${timerLabel(c.disappearingSeconds)}`);
  }
  $('chat-sub').textContent = sub.join(' · ');
  renderRequestBar();
  renderToNewest();
}

async function selectConversation(id) {
  if (id === selectedId) {
    return;
  }
  leavingConversation();
  // A recording in progress stays with its chat as a draft.
  if (recording) {
    await stopRecording({ send: false });
  }
  endSelect();
  selectedId = id;
  applyGroupBackground();
  messages = new Map();
  nextCursor = null;
  newerCursor = null;
  unreadLine = null;
  unreadLineEl = null;
  collapseSidebar();
  renderDrafts();
  clearExpiryTimers();
  closePopovers();
  cancelReply();
  resetLinkPreview();
  scheduleLinkPreview();
  closeScheduledList();
  renderScheduledButton();
  // Mentions name members of the chat they were typed in.
  dropComposeMentions();
  $('send-error').hidden = true;
  $('empty').hidden = true;
  $('chat-head').hidden = false;
  $('messages').hidden = false;
  $('composer').hidden = false;
  renderChatHeader();
  renderConversations();
  renderVoiceDraft();
  $('message-list').replaceChildren();
  opening = true;
  privateLinks = { byGroupMessage: new Map(), byReply: new Map() };
  const links = loadPrivateLinks(id);
  try {
    await loadMessages();
    await links;
    const unread = conversations.get(id)?.unreadCount ?? 0;
    if (unread > 0) {
      await placeUnreadLine(unread);
    }
    if (id !== selectedId) {
      return;
    }
    renderMessages();
    // As Signal: open at the first unread message, else at the newest.
    if (unreadLine && unreadLineEl) {
      const box = $('messages');
      box.scrollTop +=
        unreadLineEl.getBoundingClientRect().top -
        box.getBoundingClientRect().top -
        8;
    } else {
      $('messages').scrollTop = $('messages').scrollHeight;
    }
    renderToNewest();
  } catch (error) {
    showError(`Couldn't load messages (${error.code ?? error.message}).`);
  } finally {
    if (id === selectedId) {
      opening = false;
    }
  }
  renderTyping();
  focusCompose();
  maybeMarkRead({ opened: true });
}

// Marks the open chat read in Signal, only while the user can see it.
// Note to Self only when you open it (decision F52): a new note stays
// unread until you leave and come back.
async function maybeMarkRead({ opened = false } = {}) {
  const c = conversations.get(selectedId);
  if (c?.noteToSelf && !opened) {
    return;
  }
  if (markReadInFlight) {
    markReadAgain = true;
    return;
  }
  if (
    !c ||
    opening ||
    // After a jump, until the newest messages are loaded.
    newerCursor !== null ||
    // As Signal: only once you've scrolled down to the newest message.
    !nearBottom() ||
    document.visibilityState !== 'visible' ||
    !document.hasFocus() ||
    !(c.unreadCount > 0 || c.markedUnread)
  ) {
    return;
  }
  const newest = sortedMessages().at(-1);
  if (!newest) {
    return;
  }
  markReadInFlight = true;
  try {
    await api('api/markRead', {
      conversationId: c.id,
      upToMessageId: newest.id,
    });
  } catch {
    // Signal sends conversation.updated when the count changes; nothing to do.
  } finally {
    markReadInFlight = false;
  }
  if (markReadAgain) {
    markReadAgain = false;
    maybeMarkRead({ opened });
  }
}

function showError(text) {
  $('send-error').hidden = false;
  $('send-error').textContent = text;
}

let toastTimer;
function toast(text) {
  const box = $('toast');
  box.textContent = text;
  box.hidden = false;
  clearTimeout(toastTimer);
  // Long enough to read.
  toastTimer = setTimeout(
    () => {
      box.hidden = true;
    },
    Math.max(2000, text.length * 60)
  );
}

// --- message actions ---------------------------------------------------------

function closePopovers() {
  $('reaction-picker').hidden = true;
  $('more-menu').hidden = true;
  $('emoji-picker').hidden = true;
  $('reaction-viewer').hidden = true;
  $('mention-picker').hidden = true;
  $('format-menu').hidden = true;
  $('sticker-picker').hidden = true;
  $('gif-picker').hidden = true;
  gifPicker = null;
}

// anchor: an element, or a rect taken before its element was hidden.
function placePopover(popover, anchor) {
  popover.hidden = false;
  const a =
    'getBoundingClientRect' in anchor ? anchor.getBoundingClientRect() : anchor;
  const p = popover.getBoundingClientRect();
  const left = Math.min(
    Math.max(8, a.left + a.width / 2 - p.width / 2),
    window.innerWidth - p.width - 8
  );
  const above = a.top - p.height - 6;
  const top = Math.max(
    8,
    Math.min(
      above >= 8 ? above : a.bottom + 6,
      window.innerHeight - p.height - 8
    )
  );
  popover.style.left = `${left}px`;
  popover.style.top = `${top}px`;
}

async function getPreferredReactions() {
  if (!preferredReactions) {
    try {
      preferredReactions = (await api('api/reactions')).emoji;
    } catch {
      return ['❤️', '👍', '👎', '😂', '😮', '😢'];
    }
  }
  return preferredReactions;
}

async function openReactionPicker(m, anchor) {
  closePopovers();
  const picker = $('reaction-picker');
  const mine = m.reactions.find(r => r.fromMe)?.emoji;
  const emoji = await getPreferredReactions();
  picker.replaceChildren(
    ...emoji.map(e => {
      const button = el('button', `pick${e === mine ? ' mine' : ''}`);
      button.type = 'button';
      button.append(el('span', 'emoji', e));
      button.title = e === mine ? 'Remove reaction' : `React ${e}`;
      button.addEventListener('click', ev => {
        ev.stopPropagation();
        closePopovers();
        sendReaction(m, e, e === mine);
      });
      return button;
    }),
    morePicks(m, mine)
  );
  placePopover(picker, anchor);
}

// The ⋯ after the quick reactions: Signal's full picker.
function morePicks(m, mine) {
  const more = el('button', 'pick pick-more');
  more.type = 'button';
  more.title = 'More reactions';
  more.setAttribute('aria-label', 'More reactions');
  more.append(icon('more'));
  more.addEventListener('click', ev => {
    ev.stopPropagation();
    const anchor = $('reaction-picker');
    openEmojiPicker(anchor, e => sendReaction(m, e, e === mine));
  });
  return more;
}

// --- full emoji picker ---------------------------------------------------------

const EMOJI_TABS = [
  ['recent', 'cat-recent', 'Recently used'],
  ['SMILIES_AND_PEOPLE', 'cat-smileys', 'Smileys & people'],
  ['ANIMALS_AND_NATURE', 'cat-animals', 'Animals & nature'],
  ['FOOD_AND_DRINK', 'cat-food', 'Food & drink'],
  ['ACTIVITIES', 'cat-activities', 'Activities'],
  ['TRAVEL_AND_PLACES', 'cat-travel', 'Travel & places'],
  ['OBJECTS', 'cat-objects', 'Objects'],
  ['SYMBOLS', 'cat-symbols', 'Symbols'],
  ['FLAGS', 'cat-flags', 'Flags'],
];

let emojiCatalog = null;
let emojiPick = null;

async function loadEmojiCatalog() {
  emojiCatalog ??= await api('api/emoji');
  return emojiCatalog;
}

function emojiButton(e, label) {
  const button = el('button', 'emoji-cell');
  button.type = 'button';
  button.title = label ? `:${label}:` : e;
  button.append(el('span', 'emoji', e));
  button.addEventListener('click', ev => {
    ev.stopPropagation();
    const pick = emojiPick;
    closePopovers();
    pick?.(e);
  });
  return button;
}

function emojiSection(id, title, cells) {
  const section = el('div', 'emoji-section');
  section.dataset.category = id;
  section.append(
    el('div', 'emoji-section-title', title),
    el('div', 'emoji-grid')
  );
  section.lastChild.append(...cells);
  return section;
}

async function openEmojiPicker(anchorElement, onPick) {
  const anchor = anchorElement.getBoundingClientRect();
  const picker = $('emoji-picker');
  emojiPick = onPick;
  let catalog;
  let recent = [];
  try {
    [catalog, { recent = [] }] = await Promise.all([
      loadEmojiCatalog(),
      api('api/reactions'),
    ]);
  } catch (error) {
    toast(`Couldn't load emoji (${error.code ?? error.message}).`);
    return;
  }
  closePopovers();
  emojiPick = onPick;

  const names = new Map();
  for (const category of catalog.categories) {
    for (const [e, name] of category.emoji) {
      names.set(e, name);
    }
  }

  const search = el('input', 'emoji-search');
  search.type = 'search';
  search.placeholder = 'Search emoji';
  search.autocomplete = 'off';
  search.spellcheck = false;
  const body = el('div', 'emoji-body');
  const tabs = el('div', 'emoji-tabs');

  const sections = [];
  if (recent.length > 0) {
    sections.push(
      emojiSection(
        'recent',
        'Recently Used',
        recent.map(e => emojiButton(e, names.get(e)))
      )
    );
  }
  for (const category of catalog.categories) {
    const title = EMOJI_TABS.find(([id]) => id === category.id)?.[2] ?? '';
    sections.push(
      emojiSection(
        category.id,
        title,
        category.emoji.map(([e, name]) => emojiButton(e, name))
      )
    );
  }
  body.replaceChildren(...sections);

  for (const [id, tabIcon, title] of EMOJI_TABS) {
    const target = sections.find(sec => sec.dataset.category === id);
    if (!target) {
      continue;
    }
    const tab = el('button', 'emoji-tab');
    tab.type = 'button';
    tab.title = title;
    tab.setAttribute('aria-label', title);
    tab.append(icon(tabIcon));
    tab.addEventListener('click', ev => {
      ev.stopPropagation();
      search.value = '';
      body.replaceChildren(...sections);
      body.scrollTop = target.offsetTop - body.offsetTop;
    });
    tabs.append(tab);
  }

  search.addEventListener('input', () => {
    const query = search.value.trim().toLowerCase().replace(/^:/, '');
    if (query === '') {
      body.replaceChildren(...sections);
      return;
    }
    const words = query.split(/\s+/);
    const found = [];
    for (const [e, name] of names) {
      const label = name.toLowerCase();
      if (words.every(w => label.includes(w))) {
        found.push(emojiButton(e, name));
      }
      if (found.length >= 200) {
        break;
      }
    }
    body.replaceChildren(
      found.length > 0
        ? emojiSection('search', 'Results', found)
        : el('div', 'emoji-none', 'No emoji found')
    );
  });
  search.addEventListener('keydown', ev => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      body.querySelector('.emoji-cell')?.click();
    }
  });

  // Signal's skin tone choice, beside the search box.
  const head = el('div', 'emoji-head');
  head.append(search);
  if (canManageSettings() && signalSettings) {
    const current =
      SKIN_TONE_HANDS.find(([tone]) => tone === signalSettings.emojiSkinTone) ??
      SKIN_TONE_HANDS[0];
    const toneButton = el('button', 'emoji-tone-button');
    toneButton.type = 'button';
    toneButton.title = 'Skin tone';
    toneButton.setAttribute('aria-label', 'Skin tone');
    toneButton.append(el('span', 'emoji', current[1]));
    const tones = skinTonePicker(signalSettings.emojiSkinTone, async tone => {
      await changeSetting('emojiSkinTone', tone);
      openEmojiPicker(anchorElement, onPick);
    });
    tones.hidden = true;
    toneButton.addEventListener('click', ev => {
      ev.stopPropagation();
      tones.hidden = !tones.hidden;
    });
    head.append(toneButton);
    picker.replaceChildren(head, tones, body, tabs);
  } else {
    picker.replaceChildren(head, body, tabs);
  }
  placePopover(picker, anchor);
  search.focus();
}

// --- settings -------------------------------------------------------------------

// Signal's own settings (the ones that make sense here), plus the page's
// theme. Account-wide ones change on every device, as in Signal.
let signalSettings = null;
let settingsSection = 'profile';
// Signal's profile (profile.get), and the edits not saved yet.
let signalProfile = null;
let profileDraft = null;
let profileSaving = false;

const SKIN_TONE_HANDS = [
  ['', '✋', 'Default (yellow)'],
  ['1F3FB', '✋🏻', 'Light'],
  ['1F3FC', '✋🏼', 'Medium-light'],
  ['1F3FD', '✋🏽', 'Medium'],
  ['1F3FE', '✋🏾', 'Medium-dark'],
  ['1F3FF', '✋🏿', 'Dark'],
];

const DISAPPEARING_CHOICES = [
  [0, 'Off'],
  [4 * 7 * 86400, '4 weeks'],
  [7 * 86400, '1 week'],
  [86400, '1 day'],
  [8 * 3600, '8 hours'],
  [3600, '1 hour'],
  [300, '5 minutes'],
  [30, '30 seconds'],
];

function canManageSettings() {
  return capabilities.includes('settings.manage');
}

async function loadSettings() {
  if (!canManageSettings()) {
    signalSettings = null;
    return null;
  }
  try {
    ({ settings: signalSettings } = await api('api/settings'));
  } catch {
    // Older Signal: the page works without them.
  }
  return signalSettings;
}

async function loadProfile() {
  if (!canManageSettings()) {
    signalProfile = null;
    return;
  }
  try {
    ({ profile: signalProfile } = await api('api/profile'));
    profileDraft = null;
  } catch {
    // Older Signal: no profile editor.
  }
}

const PROFILE_FIELDS = ['firstName', 'familyName', 'aboutText', 'aboutEmoji'];

function profileValues() {
  return profileDraft ?? signalProfile;
}

function editProfile(field, value) {
  profileDraft = { ...profileValues(), [field]: value };
}

function profileChanged() {
  return (
    profileDraft !== null &&
    PROFILE_FIELDS.some(field => profileDraft[field] !== signalProfile[field])
  );
}

async function saveProfile() {
  const draft = profileValues();
  if (draft.firstName.trim() === '') {
    toast('Your first name is required.');
    return;
  }
  profileSaving = true;
  renderSettings();
  try {
    ({ profile: signalProfile } = await api(
      'api/profile',
      Object.fromEntries(PROFILE_FIELDS.map(field => [field, draft[field]]))
    ));
    profileDraft = null;
    toast('Profile saved.');
  } catch (error) {
    toast(
      error.code === 'INVALID_ARGUMENT'
        ? 'Not saved: a name is up to 26 characters, about up to 140.'
        : `Not saved (${error.code ?? error.message}).`
    );
  }
  profileSaving = false;
  renderSettings();
}

// As Signal's avatar editor: a centered square, at most 512 pixels.
async function squarePhoto(file, max = 512) {
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const out = Math.min(side, max);
  const canvas = document.createElement('canvas');
  canvas.width = out;
  canvas.height = out;
  canvas
    .getContext('2d')
    .drawImage(
      bitmap,
      (bitmap.width - side) / 2,
      (bitmap.height - side) / 2,
      side,
      side,
      0,
      0,
      out,
      out
    );
  bitmap.close();
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      blob => (blob ? resolve(blob) : reject(new Error('not an image'))),
      'image/jpeg',
      0.9
    )
  );
}

function pickCustomPhoto(conversationId, button) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) {
      return;
    }
    let photo;
    try {
      photo = await squarePhoto(file, 640);
    } catch {
      toast("That file isn't a picture.");
      return;
    }
    await changeCustomPhoto(conversationId, photo, button);
  });
  input.click();
}

// Your own photo for someone (decision F44). photo: a Blob, or null to remove.
async function changeCustomPhoto(conversationId, photo, button) {
  button.disabled = true;
  try {
    const res = await fetch(
      `api/customPhoto?${new URLSearchParams({ conversationId })}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: photo ?? new Blob([]),
      }
    );
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data?.error?.code ?? res.status);
    }
    setCustomPhotos(data.versions);
  } catch (error) {
    toast(`Photo not changed (${error.message}).`);
  } finally {
    button.disabled = false;
  }
}

// photo: a Blob, or null to remove it.
async function changeProfilePhoto(photo) {
  profileSaving = true;
  renderSettings();
  try {
    const res = await fetch('api/profilePhoto', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: photo ?? new Blob([]),
    });
    const data = await res.json();
    if (!res.ok) {
      throw Object.assign(new Error(`HTTP ${res.status}`), {
        code: data.error?.code,
      });
    }
    signalProfile = data.profile;
    toast(photo ? 'Photo changed.' : 'Photo removed.');
  } catch (error) {
    toast(`Photo not changed (${error.code ?? error.message}).`);
  }
  profileSaving = false;
  renderSettings();
}

function pickProfilePhoto() {
  const input = el('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.addEventListener('change', async () => {
    const [file] = input.files;
    if (!file) {
      return;
    }
    let photo;
    try {
      photo = await squarePhoto(file);
    } catch {
      toast("That file isn't a picture this browser can read.");
      return;
    }
    await changeProfilePhoto(photo);
  });
  input.click();
}

function profileInput(field, placeholder, maxLength) {
  const input = el('input', 'setting-input');
  input.type = 'text';
  input.placeholder = placeholder;
  input.maxLength = maxLength;
  input.value = profileValues()[field];
  input.disabled = profileSaving;
  input.addEventListener('input', () => {
    editProfile(field, input.value);
    $('profile-save').disabled = profileSaving || !profileChanged();
  });
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && profileChanged()) {
      saveProfile();
    }
  });
  return input;
}

function profileRows() {
  const p = profileValues();
  const photo = el('div', 'profile-photo');
  photo.append(
    avatar(
      signalProfile.conversationId,
      {
        title: [signalProfile.firstName, signalProfile.familyName].join(' '),
        avatarColor: signalProfile.avatarColor,
        avatarVersion: signalProfile.avatarVersion,
      },
      80
    )
  );
  const photoButtons = el('div', 'profile-photo-buttons');
  const change = el('button', 'setting-button', 'Change photo');
  change.type = 'button';
  change.disabled = profileSaving;
  change.addEventListener('click', pickProfilePhoto);
  photoButtons.append(change);
  if (signalProfile.avatarVersion) {
    const remove = el('button', 'setting-button', 'Remove photo');
    remove.type = 'button';
    remove.disabled = profileSaving;
    remove.addEventListener('click', () => {
      if (confirm('Remove your profile photo?')) {
        changeProfilePhoto(null);
      }
    });
    photoButtons.append(remove);
  }
  photo.append(photoButtons);

  const names = el('div', 'profile-fields');
  names.append(
    profileInput('firstName', 'First name (required)', 26),
    profileInput('familyName', 'Last name (optional)', 26)
  );

  const about = el('div', 'profile-fields profile-about');
  const emoji = el('button', 'profile-emoji');
  emoji.type = 'button';
  emoji.title = 'About emoji';
  emoji.disabled = profileSaving;
  if (p.aboutEmoji) {
    emoji.append(el('span', 'emoji', p.aboutEmoji));
  } else {
    emoji.append(icon('react'));
  }
  emoji.addEventListener('click', ev => {
    ev.stopPropagation();
    openEmojiPicker(emoji, picked => {
      closePopovers();
      editProfile('aboutEmoji', picked);
      renderSettings();
    });
  });
  about.append(
    emoji,
    profileInput('aboutText', 'Write a few words about yourself', 140)
  );
  if (p.aboutEmoji || p.aboutText) {
    const clear = el('button', 'setting-button', 'Clear');
    clear.type = 'button';
    clear.disabled = profileSaving;
    clear.addEventListener('click', () => {
      editProfile('aboutEmoji', '');
      editProfile('aboutText', '');
      renderSettings();
    });
    about.append(clear);
  }

  const actions = el('div', 'profile-actions');
  const save = el(
    'button',
    'setting-button primary',
    profileSaving ? 'Saving…' : 'Save'
  );
  save.id = 'profile-save';
  save.type = 'button';
  save.disabled = profileSaving || !profileChanged();
  save.addEventListener('click', saveProfile);
  actions.append(save);
  if (profileDraft) {
    const cancel = el('button', 'setting-button', 'Cancel');
    cancel.type = 'button';
    cancel.disabled = profileSaving;
    cancel.addEventListener('click', () => {
      profileDraft = null;
      renderSettings();
    });
    actions.append(cancel);
  }

  return [
    photo,
    el('div', 'setting-heading', 'Name'),
    names,
    el('div', 'setting-heading', 'About'),
    about,
    actions,
    settingRow(
      'Username',
      signalProfile.username
        ? 'Change or remove it in Signal on your phone.'
        : 'Set one in Signal on your phone.',
      el('span', 'setting-value', signalProfile.username ?? 'None')
    ),
    el(
      'p',
      'setting-note',
      'Your profile is visible to the people and groups you message, and to anyone you accept a message request from.'
    ),
  ];
}

function blockedRows(blocked) {
  if (blocked.length === 0) {
    return [el('p', 'setting-note', 'Nobody is blocked.')];
  }
  const dateFormat = new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  const groups = [
    ['Contacts', blocked.filter(b => b.type === 'direct')],
    ['Groups', blocked.filter(b => b.type === 'group')],
  ];
  return groups
    .filter(([, list]) => list.length > 0)
    .flatMap(([heading, list]) => [
      el('div', 'setting-heading', heading),
      ...list.map(b => {
        const row = el('div', 'blocked-row');
        const text = el('div', 'setting-text');
        text.append(el('div', 'setting-label', b.title));
        if (b.blockedAt) {
          text.append(
            el(
              'div',
              'setting-desc',
              `Blocked on ${dateFormat.format(new Date(b.blockedAt))}`
            )
          );
        }
        row.append(avatar(b.conversationId, b, 36, b.type), text);
        if (canManageChats()) {
          const unblock = el('button', 'setting-button', 'Unblock');
          unblock.type = 'button';
          unblock.addEventListener('click', () => unblockFromSettings(b));
          row.append(unblock);
        }
        return row;
      }),
    ]);
}

// --- block and unblock from Settings (decision F38), as Signal 8.35 ------------

function blockedChat(b) {
  return {
    id: b.conversationId,
    type: b.type,
    title: b.title,
    avatarColor: b.avatarColor,
    avatarVersion: b.avatarVersion,
  };
}

async function refreshBlocked() {
  await loadSettings();
  renderSettings();
}

async function unblockFromSettings(b) {
  if (await confirmBlock(blockedChat(b), false)) {
    await refreshBlocked();
  }
}

function addBlockedButton() {
  const add = el('button', 'setting-button', 'Add blocked user or group');
  add.type = 'button';
  add.addEventListener('click', openBlockChooser);
  const row = el('div', 'details-actions');
  row.append(add);
  return row;
}

// People from Signal's contact list and the groups in the chat list, minus
// those already blocked, as Signal's chooser offers them.
let blockCandidates = [];

async function openBlockChooser() {
  const blocked = new Set(
    (signalSettings?.blocked ?? []).map(b => b.conversationId)
  );
  let contacts = [];
  try {
    ({ contacts } = await api('api/contacts'));
  } catch (error) {
    toast(`Couldn't load contacts (${error.code ?? error.message}).`);
  }
  const people = contacts
    .filter(c => !c.noteToSelf && !blocked.has(c.conversationId))
    .map(c => ({ ...contactAsChat(c), match: c }));
  const groups = [...conversations.values()]
    .filter(c => c.type === 'group' && !c.blocked && !blocked.has(c.id))
    .map(c => ({ ...c, match: { title: displayTitle(c) } }));
  blockCandidates = [...people, ...groups].sort((a, b) =>
    displayTitle(a).localeCompare(displayTitle(b))
  );
  $('block-chooser-search').value = '';
  renderBlockChooser();
  $('block-chooser').hidden = false;
  $('block-chooser-search').focus();
}

function closeBlockChooser() {
  $('block-chooser').hidden = true;
  blockCandidates = [];
}

function renderBlockChooser() {
  const query = $('block-chooser-search').value.trim();
  const found = blockCandidates.filter(c => matchesContact(c.match, query));
  $('block-chooser-list').replaceChildren(
    ...(found.length === 0
      ? [el('li', 'sub', 'No chats')]
      : found.map(c => {
          const li = el('li');
          li.append(
            conversationAvatar(c, 36),
            el('span', 'title', displayTitle(c))
          );
          li.addEventListener('click', async () => {
            if (await confirmBlock(c, true)) {
              closeBlockChooser();
              await refreshBlocked();
            }
          });
          return li;
        }))
  );
}

// --- starred messages (decision F43) -----------------------------------------

// Kept by the helper: Signal Desktop has no star and stars never sync.
let starredIds = new Set();

async function loadStarredIds() {
  try {
    starredIds = new Set((await api('api/starIds')).ids);
  } catch {
    // Without the list, nothing shows as starred.
  }
}

async function setStar(m, starred) {
  try {
    await api('api/star', {
      messageId: m.id,
      conversationId: m.conversationId,
      starred,
    });
  } catch (error) {
    toast(`Couldn't star (${error.code ?? error.message}).`);
    return;
  }
  if (starred) {
    starredIds.add(m.id);
  } else {
    starredIds.delete(m.id);
  }
  if (m.conversationId === selectedId && messages.has(m.id)) {
    renderMessages();
  }
}

// One chat's starred messages, or every chat's, newest star first.
async function openStarred(conversationId = null) {
  closePopovers();
  const list = $('starred-list');
  list.replaceChildren(el('li', 'sub', 'Loading…'));
  $('starred-title').textContent = conversationId
    ? `Starred in ${displayTitle(conversations.get(conversationId) ?? { title: 'this chat' })}`
    : 'Starred messages';
  $('starred').hidden = false;
  let items = [];
  try {
    const query = conversationId
      ? `?${new URLSearchParams({ conversationId })}`
      : '';
    ({ items } = await api(`api/stars${query}`));
  } catch (error) {
    list.replaceChildren(
      el('li', 'sub', `Couldn't load (${error.code ?? error.message}).`)
    );
    return;
  }
  list.replaceChildren(
    ...(items.length === 0
      ? [el('li', 'sub', 'No starred messages. Star one from its ⋯ menu.')]
      : items.map(({ message }) => starredRow(message)))
  );
}

function starredRow(m) {
  const c = conversations.get(m.conversationId);
  const li = el('li', 'search-result');
  const from =
    m.direction === 'outgoing'
      ? 'You'
      : (m.author?.title ?? nameOf(m.authorConversationId));
  const where = c ? displayTitle(c) : 'Unknown chat';
  const title =
    c?.type === 'group' ? `${from} in ${where}` : `${from} · ${where}`;
  const text = el('span', 'row-text');
  const top = el('span', 'row-top');
  top.append(
    el('span', 'title', title),
    el('span', 'time', shortTime(m.sentAt))
  );
  text.append(top, el('span', 'preview', summarize(m)));
  li.append(c ? conversationAvatar(c, 40) : el('span', 'avatar'), text);
  li.addEventListener('click', () => {
    closeStarred();
    jumpToMessage(m);
  });
  return li;
}

function closeStarred() {
  $('starred').hidden = true;
}

$('starred-open').append(icon('star'));
$('starred-open').addEventListener('click', () => openStarred());
$('starred-close').append(icon('close'));
$('starred-close').addEventListener('click', closeStarred);
$('starred').addEventListener('click', e => {
  if (e.target === $('starred')) {
    closeStarred();
  }
});
loadStarredIds();
loadCustomPhotos();
loadKeywords();
loadAutomation();
loadStickerFavorites();
loadTranscribe().then(() => {
  if (transcribeEnabled && selectedId) {
    renderMessages();
  }
});
loadViewPrefs().then(() => {
  if (selectedId) {
    renderMessages();
  }
});

// --- group backgrounds (decision F71) ------------------------------------------
// As Backchannel Android: a group admin picks a photo, and every Backchannel
// member sees it behind that group's chat. It goes out as a photo message
// ending in GROUP_BACKGROUND_MARKER ("New group background (Backchannel)"
// in other Signal apps); the helper records which message holds it.

let groupBackgrounds = {};

async function loadGroupBackgrounds() {
  try {
    ({ backgrounds: groupBackgrounds } = await api('api/groupBackgrounds'));
  } catch {
    groupBackgrounds = {};
  }
  applyGroupBackground();
}

// Your own background for a chat (decision F72) beats the group's.
function applyGroupBackground() {
  const box = $('messages');
  const own = selectedId ? chatBackgroundVersions[selectedId] : null;
  const bg = selectedId ? groupBackgrounds[selectedId] : null;
  if (!own && !bg) {
    box.classList.remove('with-background');
    box.style.removeProperty('--chat-background');
    return;
  }
  const url = own
    ? `api/chatBackground?${new URLSearchParams({ conversationId: selectedId, v: own })}`
    : `api/attachment?${attachmentParams({ id: bg.messageId }, bg.attachmentIndex)}`;
  box.style.setProperty('--chat-background', `url("${url}")`);
  box.classList.add('with-background');
}

async function sendGroupBackground(conversationId, file) {
  try {
    const attachmentUploadIds = file ? [await uploadFile(file)] : [];
    await api('api/send', {
      conversationId,
      body: `${
        file
          ? 'New group background (Backchannel)'
          : 'Group background removed (Backchannel)'
      }${GROUP_BACKGROUND_MARKER}`,
      attachmentUploadIds,
    });
    toast(file ? 'Group background set.' : 'Group background removed.');
  } catch (error) {
    toast(
      `Couldn't change the group background (${error.code ?? error.message}).`
    );
  }
}

function pickGroupBackground(conversationId) {
  const input = el('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.addEventListener('change', () => {
    const [file] = input.files ?? [];
    if (file) {
      sendGroupBackground(conversationId, file);
    }
  });
  input.click();
}

loadGroupBackgrounds();

// --- your own chat backgrounds (decision F72) ------------------------------

// Like Signal's per-chat wallpaper on phones: a picture you pick for one
// chat, kept by the helper and shown only to you, on every page.

let chatBackgroundVersions = {};

async function loadChatBackgrounds() {
  try {
    const { versions } = await api('api/chatBackgrounds');
    setChatBackgrounds(versions);
  } catch {
    // Group backgrounds still show.
  }
}

function setChatBackgrounds(versions) {
  chatBackgroundVersions =
    versions && typeof versions === 'object' ? versions : {};
  applyGroupBackground();
  if (detailsFor) {
    openDetails(detailsFor, { refresh: true });
  }
}

// A picture no wider or taller than max, as JPEG.
async function scaledPhoto(file, max = 2560) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      blob => (blob ? resolve(blob) : reject(new Error('not an image'))),
      'image/jpeg',
      0.85
    )
  );
}

// photo: a Blob, or null to remove.
async function changeChatBackground(conversationId, photo) {
  try {
    const res = await fetch(
      `api/chatBackground?${new URLSearchParams({ conversationId })}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: photo ?? new Blob([]),
      }
    );
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data?.error?.code ?? res.status);
    }
    setChatBackgrounds(data.versions);
    toast(photo ? 'Chat background set.' : 'Chat background removed.');
  } catch (error) {
    toast(`Background not changed (${error.message}).`);
  }
}

// Immich as a source (decision F73): shown when Immich is connected.
let immichConnected = false;

async function loadImmichConnected() {
  try {
    immichConnected = Boolean((await api('api/immich/status')).connected);
  } catch {
    immichConnected = false;
  }
}

async function pickChatBackgroundFromImmich(conversationId) {
  closeDetails();
  if (selectedId !== conversationId) {
    await selectConversation(conversationId);
  }
  openImmich(async files => {
    const file = files.find(f => f.type.startsWith('image/'));
    if (!file) {
      toast('Pick a photo for the background.');
      return;
    }
    let photo;
    try {
      photo = await scaledPhoto(file);
    } catch {
      toast("That file isn't a picture.");
      return;
    }
    await changeChatBackground(conversationId, photo);
  });
}

function pickChatBackground(conversationId) {
  const input = el('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.addEventListener('change', async () => {
    const [file] = input.files ?? [];
    if (!file) {
      return;
    }
    let photo;
    try {
      photo = await scaledPhoto(file);
    } catch {
      toast("That file isn't a picture.");
      return;
    }
    await changeChatBackground(conversationId, photo);
  });
  input.click();
}

loadChatBackgrounds();
loadImmichConnected();

// --- Immich picker (decision F48) ------------------------------------------

// As Backchannel Android bc9: browse your own Immich server's recent photos,
// albums and smart search, and attach picks like any file. The helper talks
// to Immich and keeps the API key; the page never sees it.
let immichState = null;

// onAttach: where the picked files go (the composer, or a photo reply).
async function openImmich(onAttach = addDrafts) {
  closePopovers();
  if (!selectedId) {
    return;
  }
  immichState = {
    onAttach: typeof onAttach === 'function' ? onAttach : addDrafts,
    conversationId: selectedId,
    view: 'recent',
    albumId: null,
    albumName: null,
    query: '',
    items: [],
    nextPage: null,
    picked: new Map(),
    status: null,
  };
  $('immich').hidden = false;
  $('immich-body').replaceChildren(el('p', 'sub', 'Loading…'));
  $('immich-tabs').replaceChildren();
  $('immich-foot').replaceChildren();
  try {
    immichState.status = await api('api/immich/status');
    immichConnected = Boolean(immichState.status.connected);
  } catch (error) {
    immichState.status = { connected: false };
  }
  if (immichState.status.connected) {
    showImmichView('recent');
  } else {
    showImmichConnect();
  }
}

function closeImmich() {
  immichState = null;
  $('immich').hidden = true;
  $('immich-body').replaceChildren();
}

const IMMICH_ERRORS = {
  BAD_KEY: 'Immich refused that API key.',
  UNREACHABLE: "Couldn't reach that Immich server from Backchannel's server.",
  BAD_LOGIN: 'Immich refused that email or password.',
  INVALID_ARGUMENT:
    'Enter the server address (https://…) and your sign-in or an API key.',
  NOT_CONNECTED: 'Connect your Immich server first.',
};

function immichError(error) {
  return (
    IMMICH_ERRORS[error.code] ??
    `Immich failed (${error.code ?? error.message}).`
  );
}

function showImmichConnect() {
  const form = el('form', 'immich-form');
  const server = el('input', 'setting-input');
  server.type = 'url';
  server.placeholder = 'Server address, like https://photos.example.com';
  server.value = immichState.status?.url ?? '';
  // Sign in as on Immich's own login page (decision F58); an API key is
  // the other way in.
  let useKey = false;
  const email = el('input', 'setting-input');
  email.type = 'email';
  email.placeholder = 'Email';
  email.autocomplete = 'username';
  const password = el('input', 'setting-input');
  password.type = 'password';
  password.placeholder = 'Password';
  password.autocomplete = 'current-password';
  const key = el('input', 'setting-input');
  key.type = 'password';
  key.placeholder = 'API key (Immich: Account settings > API keys)';
  key.autocomplete = 'off';
  key.hidden = true;
  const swap = el('button', 'link-button', 'Use an API key instead');
  swap.type = 'button';
  swap.addEventListener('click', () => {
    useKey = !useKey;
    email.hidden = useKey;
    password.hidden = useKey;
    key.hidden = !useKey;
    swap.textContent = useKey
      ? 'Sign in with email and password instead'
      : 'Use an API key instead';
    (useKey ? key : email).focus();
  });
  const note = el(
    'p',
    'setting-note',
    "Backchannel's server signs in and keeps its own Immich key; your password isn't kept, and this page never sees the key. It browses your library and adds photos you choose to auto-save."
  );
  const save = el('button', 'setting-button primary', 'Connect');
  save.type = 'submit';
  form.append(server, email, password, key, swap, note, save);
  if (immichState.status?.connected) {
    const disconnect = el('button', 'setting-button', 'Disconnect');
    disconnect.type = 'button';
    disconnect.addEventListener('click', async () => {
      await api('api/immich/config', { url: '', apiKey: '' }).catch(() => {});
      immichState.status = { connected: false, url: null };
      showImmichConnect();
    });
    form.append(disconnect);
  }
  form.addEventListener('submit', async e => {
    e.preventDefault();
    save.disabled = true;
    try {
      immichState.status = await api(
        'api/immich/config',
        useKey
          ? { url: server.value.trim(), apiKey: key.value.trim() }
          : {
              url: server.value.trim(),
              email: email.value.trim(),
              password: password.value,
            }
      );
      showImmichView('recent');
    } catch (error) {
      toast(immichError(error));
      save.disabled = false;
    }
  });
  $('immich-tabs').replaceChildren();
  $('immich-foot').replaceChildren();
  $('immich-body').replaceChildren(form);
  setTimeout(() => (server.value ? email : server).focus());
}

// What the Immich search box looks at (decision F80), kept on this browser.
const IMMICH_SEARCH_MODES = [
  ['smart', 'Context', 'what the picture shows, like "dog on a beach"'],
  ['description', 'Description', 'words in the caption'],
  ['ocr', 'Text in picture', 'text written in the picture'],
  ['fileName', 'File name', 'part of the file name'],
];

function immichSearchMode() {
  const mode = localStorage.getItem('immichSearchMode');
  return IMMICH_SEARCH_MODES.some(([m]) => m === mode) ? mode : 'smart';
}

function immichSearchHint() {
  const mode = immichSearchMode();
  if (mode === 'ocr') {
    return 'Finds pictures with this text written in them.';
  }
  return 'Type plain words; no + or quotes needed. Pictures matching every word come first, then those matching some.';
}

function renderImmichTabs() {
  const tabs = $('immich-tabs');
  const tab = (view, label) => {
    const b = el(
      'button',
      `setting-button small${immichState.view === view ? ' primary' : ''}`,
      label
    );
    b.type = 'button';
    b.addEventListener('click', () => showImmichView(view));
    return b;
  };
  // Inside an album, the box searches just that album (decision F78).
  const inAlbum =
    immichState.view === 'album' || immichState.view === 'albumSearch';
  const search = el('input', 'setting-input');
  search.type = 'search';
  const [, , what] =
    IMMICH_SEARCH_MODES.find(([m]) => m === immichSearchMode()) ?? [];
  search.placeholder = inAlbum
    ? `Search in ${immichState.albumName ?? 'this album'}: ${what}`
    : `Search ${what}`;
  search.title = immichSearchHint();
  const mode = el('select', 'setting-input immich-search-mode');
  mode.title = 'What to search';
  for (const [value, label] of IMMICH_SEARCH_MODES) {
    const option = el('option', '', label);
    option.value = value;
    option.selected = value === immichSearchMode();
    mode.append(option);
  }
  mode.addEventListener('change', () => {
    localStorage.setItem('immichSearchMode', mode.value);
    const view = immichState.view;
    if (view === 'search' || view === 'albumSearch') {
      showImmichView(view);
    } else {
      renderImmichTabs();
    }
  });
  search.value =
    immichState.view === 'albumSearch' || !inAlbum ? immichState.query : '';
  search.addEventListener('keydown', e => {
    if (e.key !== 'Enter') {
      return;
    }
    e.preventDefault();
    const query = search.value.trim();
    if (inAlbum && !query) {
      showImmichView('album');
    } else if (query) {
      immichState.query = query;
      showImmichView(inAlbum ? 'albumSearch' : 'search');
    }
  });
  const settings = el('button', 'icon-button');
  settings.type = 'button';
  settings.title = 'Immich server';
  settings.append(icon('settings'));
  settings.addEventListener('click', showImmichConnect);
  tabs.replaceChildren(
    tab('recent', 'Recent'),
    tab('albums', 'Albums'),
    mode,
    search,
    settings
  );
}

async function showImmichView(view, { more = false } = {}) {
  const state = immichState;
  if (!state) {
    return;
  }
  state.view = view;
  if (view !== 'album' && view !== 'albumSearch') {
    state.albumId = view === 'recent' ? null : state.albumId;
  }
  renderImmichTabs();
  renderImmichFoot();
  const body = $('immich-body');
  if (!more) {
    state.items = [];
    state.nextPage = null;
    body.replaceChildren(el('p', 'sub', 'Loading…'));
  }
  try {
    if (view === 'albums') {
      const { albums } = await api('api/immich/albums');
      if (immichState !== state) {
        return;
      }
      body.replaceChildren(immichAlbums(albums));
      return;
    }
    const page = more ? state.nextPage : 1;
    const params = new URLSearchParams(
      typeof page === 'string' ? { cursor: page } : { page: String(page) }
    );
    let path = 'api/immich/recent';
    if (view === 'search' || view === 'albumSearch') {
      path = 'api/immich/search';
      params.set('q', state.query);
      params.set('mode', immichSearchMode());
      if (view === 'albumSearch') {
        params.set('albumId', state.albumId);
      }
    } else if (view === 'album') {
      params.set('albumId', state.albumId);
    }
    const { items, nextPage } = await api(`${path}?${params}`);
    if (immichState !== state) {
      return;
    }
    // A ranked first page (decision F79) may repeat on later pages.
    const shown = new Set(state.items.map(item => item.id));
    state.items.push(...items.filter(item => !shown.has(item.id)));
    state.nextPage = nextPage;
    body.replaceChildren(
      ...(path === 'api/immich/search'
        ? [el('p', 'sub immich-search-hint', immichSearchHint())]
        : []),
      immichAssetGrid()
    );
  } catch (error) {
    if (immichState === state) {
      body.replaceChildren(el('p', 'sub', immichError(error)));
    }
  }
}

function immichThumb(id) {
  const img = el('img');
  img.alt = '';
  img.loading = 'lazy';
  img.src = `api/immich/thumbnail?${new URLSearchParams({ id })}`;
  return img;
}

// Album search and sort (decision F59), as Backchannel Android. The sort
// is remembered on this browser.
const ALBUM_SORTS = [
  ['name', 'Name', (a, b) => a.name.localeCompare(b.name)],
  ['updated', 'Recently updated', (a, b) => b.updatedAt - a.updatedAt],
  ['newest', 'Newest photos', (a, b) => b.newestAt - a.newestAt],
  ['count', 'Most items', (a, b) => b.count - a.count],
];

function immichAlbums(albums) {
  const wrap = el('div', 'immich-albums');
  const bar = el('div', 'immich-album-bar');
  const search = el('input', 'setting-input');
  search.type = 'search';
  search.placeholder = 'Search albums';
  search.setAttribute('aria-label', 'Search albums');
  let sort = 'name';
  try {
    sort = localStorage.getItem('immichAlbumSort') || 'name';
  } catch {
    // Default sort.
  }
  const select = settingSelect(
    sort,
    ALBUM_SORTS.map(([key, label]) => [key, label]),
    value => {
      sort = value;
      try {
        localStorage.setItem('immichAlbumSort', value);
      } catch {
        // Not remembered.
      }
      render();
    }
  );
  select.setAttribute('aria-label', 'Sort albums');
  bar.append(search, select);
  const grid = el('div');
  const render = () => {
    const query = search.value.trim().toLocaleLowerCase();
    const compare =
      ALBUM_SORTS.find(([key]) => key === sort)?.[2] ?? ALBUM_SORTS[0][2];
    const shown = albums
      .filter(a => !query || a.name.toLocaleLowerCase().includes(query))
      .sort(compare);
    grid.replaceChildren(
      shown.length === 0 && albums.length > 0
        ? el('p', 'sub', 'No albums match.')
        : immichAlbumGrid(shown)
    );
  };
  search.addEventListener('input', render);
  render();
  wrap.append(bar, grid);
  setTimeout(() => search.focus());
  return wrap;
}

function immichAlbumGrid(albums) {
  if (albums.length === 0) {
    return el('p', 'sub', 'No albums.');
  }
  const grid = el('div', 'immich-grid');
  for (const album of albums) {
    const tile = el('button', 'immich-tile');
    tile.type = 'button';
    if (album.thumbnailId) {
      tile.append(immichThumb(album.thumbnailId));
    }
    tile.append(
      el('span', 'immich-album-name', `${album.name} (${album.count})`)
    );
    tile.addEventListener('click', () => {
      immichState.albumId = album.id;
      immichState.albumName = album.name;
      showImmichView('album');
    });
    grid.append(tile);
  }
  return grid;
}

function immichAssetGrid() {
  const state = immichState;
  const wrap = el('div');
  if (state.view === 'album') {
    wrap.append(el('p', 'sub', state.albumName ?? 'Album'));
  } else if (state.view === 'albumSearch') {
    const head = el('p', 'sub');
    const back = el('button', 'link-button', state.albumName ?? 'Album');
    back.type = 'button';
    back.title = 'Show the whole album';
    back.addEventListener('click', () => showImmichView('album'));
    head.append(back, ` · "${state.query}"`);
    wrap.append(head);
  }
  if (state.items.length === 0) {
    wrap.append(el('p', 'sub', 'Nothing here.'));
    return wrap;
  }
  const grid = el('div', 'immich-grid');
  for (const item of state.items) {
    const tile = el('button', 'immich-tile');
    tile.type = 'button';
    tile.title = item.fileName;
    tile.append(immichThumb(item.id));
    if (item.type === 'video') {
      tile.append(el('span', 'immich-video', '▶ Video'));
    }
    const mark = () => {
      tile.classList.toggle('picked', state.picked.has(item.id));
      tile.querySelector('.immich-check')?.remove();
      if (state.picked.has(item.id)) {
        tile.append(
          el(
            'span',
            'immich-check',
            String([...state.picked.keys()].indexOf(item.id) + 1)
          )
        );
      }
    };
    tile.addEventListener('click', () => {
      if (state.picked.has(item.id)) {
        state.picked.delete(item.id);
      } else if (state.picked.size < MAX_DRAFTS) {
        state.picked.set(item.id, item);
      } else {
        toast(`At most ${MAX_DRAFTS} at a time.`);
      }
      // Numbers shift when one is taken out.
      grid.querySelectorAll('.immich-tile').forEach(t => t.refresh?.());
      renderImmichFoot();
    });
    tile.refresh = mark;
    mark();
    grid.append(tile);
  }
  wrap.append(grid);
  if (state.nextPage) {
    const more = el('button', 'setting-button immich-more', 'Load more');
    more.type = 'button';
    more.addEventListener('click', () => {
      more.disabled = true;
      showImmichView(state.view, { more: true });
    });
    wrap.append(more);
  }
  return wrap;
}

function renderImmichFoot() {
  const state = immichState;
  const count = el(
    'span',
    'sub',
    state.picked.size
      ? `${state.picked.size} selected`
      : 'Pick photos or videos'
  );
  const attach = el('button', 'setting-button primary', 'Attach');
  attach.type = 'button';
  attach.disabled = state.picked.size === 0;
  attach.addEventListener('click', () => attachImmich(attach));
  $('immich-foot').replaceChildren(count, attach);
}

async function attachImmich(button) {
  const state = immichState;
  button.disabled = true;
  button.textContent = 'Getting files…';
  const files = [];
  try {
    for (const item of state.picked.values()) {
      const res = await fetch(
        `api/immich/original?${new URLSearchParams({ id: item.id, mimeType: item.mimeType })}`
      );
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw Object.assign(new Error(`HTTP ${res.status}`), {
          code: data.error?.code,
        });
      }
      const blob = await res.blob();
      const converted =
        blob.type !== item.mimeType && blob.type.startsWith('image/jpeg');
      const name = converted
        ? item.fileName.replace(/\.[^.]+$/, '') + '.jpg'
        : item.fileName || 'photo';
      files.push(new File([blob], name, { type: blob.type || item.mimeType }));
    }
  } catch (error) {
    toast(immichError(error));
    button.disabled = false;
    button.textContent = 'Attach';
    return;
  }
  if (immichState !== state) {
    return;
  }
  if (selectedId === state.conversationId || state.onAttach !== addDrafts) {
    state.onAttach(files);
  }
  closeImmich();
}

$('immich-open').append(icon('media'));
$('immich-open').addEventListener('click', () => openImmich());
$('immich-close').append(icon('close'));
$('immich-close').addEventListener('click', closeImmich);
$('immich').addEventListener('click', e => {
  if (e.target === $('immich')) {
    closeImmich();
  }
});

// --- What's New (decision F45) ---------------------------------------------

// Newest first. As Backchannel Android for now: every entry since the
// beginning shows, and the ones since your last look are marked New.
const WHATS_NEW = [
  [
    '2026-12-31',
    [
      'Schedule a forward: in the Forward window, pick the chats and click "Schedule…" to send it later. It shows with your scheduled messages.',
    ],
  ],
  [
    '2026-12-29',
    [
      "Photo zoom: click the magnifier by a photo's corner (or double-click the photo), then scroll to zoom and drag to move. Escape or the magnifier goes back.",
      "Note to Self's preview in the chat list no longer shows chat background sync text.",
    ],
  ],
  [
    '2026-12-29',
    [
      'Forwarding with an @tag: each group gets the tag only if that person is in it; other chats get the message without their name.',
    ],
  ],
  [
    '2026-12-29',
    [
      'Side chats: right-click a group message and choose "Start side chat" to make a new group with some of its members. Its first message quotes the original, with "Go to original message".',
      'Jump to date… and, in groups, Messages from… in the chat menu.',
      'Export chat… in the chat menu saves a chat as a web page with photos (.zip) or plain text. It all stays on this computer.',
    ],
  ],
  [
    '2026-12-28',
    [
      "View safety number: open a person's chat details to see your safety number with them, and mark them verified.",
    ],
  ],
  [
    '2026-12-24',
    [
      'Immich search has a switch for what to search: Context (what the picture shows), Description (caption), Text in picture, or File name. Plain words work; pictures matching every word come first.',
    ],
  ],
  [
    '2026-12-23',
    [
      'Immich search with several words now shows first the photos whose caption or file name has all of them, then the rest.',
    ],
  ],
  [
    '2026-12-22',
    [
      'Immich picker: open an album and the search box searches just that album.',
      'Settings > Immich: untick albums to keep them out of the Immich search. They stay under Albums, searchable once opened.',
    ],
  ],
  [
    '2026-12-21',
    [
      'Time format in Settings > Appearance: System, 12-hour or 24-hour, as in Signal Desktop.',
      "In a group, clicking someone's name opens your 1:1 chat with them, as in Signal Desktop; their photo still opens their details.",
    ],
  ],
  [
    '2026-12-17',
    [
      "Group details: the group's options, link, permissions and buttons now come before the member list, so big groups need no long scroll. Leave group stays at the bottom.",
    ],
  ],
  [
    '2026-12-14',
    [
      'Alt+Up and Alt+Down open the chat above or below in the list, as in Signal Desktop; add Shift to jump to the next unread chat.',
    ],
  ],
  [
    '2026-12-11',
    [
      'Chat backgrounds can come from Immich, and follow you between Backchannel on your phone and here.',
      "Immich picker: Recent shows only timeline photos that aren't in an album; albums still show everything in them, archived photos too.",
    ],
  ],
  [
    '2026-12-10',
    [
      "Chat background for any chat: pick Chat background… in the chat's details. Only you see it, and it beats a group's own background.",
    ],
  ],
  [
    '2026-12-09',
    [
      "Group backgrounds: a group admin can pick a photo in the group's details, and everyone using Backchannel sees it behind that chat.",
    ],
  ],
  [
    '2026-12-08',
    [
      'Resize the chat list: drag the line between it and the chat. The width is remembered; double-click the line to reset it.',
    ],
  ],
  [
    '2026-12-02',
    [
      'Select messages: pick Select in a message\'s menu, click more messages, then forward or delete them together. "Forward as one message" joins their text, photos and files, in order, into a single message.',
      "Read aloud: the speaker button next to React reads a message out loud with your computer's voice. Click it again to stop.",
    ],
  ],
  [
    '2026-11-30',
    [
      "Message info: pick Info in any message's menu to see when it was sent and received, and who it was delivered to and read by.",
    ],
  ],
  [
    '2026-11-24',
    [
      'A formatting bar over the message box: bold, italic, strikethrough, monospace, spoiler, bullets and numbered lists. With nothing selected, a button sets the style for what you type next.',
      'Shortcuts: Ctrl+B bold, Ctrl+I italic, Ctrl+E monospace, Ctrl+Shift+X strikethrough, Ctrl+Shift+B spoiler, Ctrl+Shift+8 bullets, Ctrl+Shift+7 numbered list.',
      'Forward and share list order: pinned chats, then recent chats, then other groups, then other people.',
      'Drag pinned chats to reorder them; the order syncs to your phone.',
    ],
  ],
  [
    '2026-11-23',
    [
      "Manage your sticker packs, as in Signal's Stickers screen: the ⚙ at the end of the sticker picker adds or removes packs, including Signal's artist series and packs you got in messages.",
      'A private reply to a group message names the group in its quote, as Signal 8.39 does, whichever phone or computer sent it.',
    ],
  ],
  [
    '2026-11-17',
    [
      "Starred messages are kept: a chat's disappearing-messages timer skips them, and they can't be deleted until you unstar them.",
    ],
  ],
  [
    '2026-11-16',
    [
      'Favorite stickers, as Signal 8.36: a Favorites tab in the sticker picker.',
      "Long-press or right-click a sticker in the picker to see it full size, then send it or add it to favorites. A sticker message's ⋯ menu adds favorites too.",
    ],
  ],
  [
    '2026-11-11',
    [
      "Blur photos and videos until you click them: everywhere (Settings, Chats) or per chat (the chat's ⋯ menu).",
      "Delete just one photo from the viewer, or a message's attachments from its ⋯ menu, and keep the text. Your linked devices follow.",
      'Search inside All media: names, captions, file names and links.',
      "Remove a contact from a chat's ⋯ menu, as Signal's Remove. The chat stays.",
      'Auto-reply (Settings, Chats): a new message in a 1:1 chat gets your away text, sent from the server even with this page closed.',
      "Save received photos and videos to your Immich, from every chat (Settings, Chats) or chosen ones (the chat's ⋯ menu).",
      'Connect Immich with your email and password; an API key still works.',
      'Search and sort your Immich albums in the picker.',
      "Voice messages show a transcript, made by a speech server on your own machine (the kit's optional transcribe service).",
      'Send silently: hold or right-click Send. Other Backchannel users get no alert; other Signal apps still notify.',
    ],
  ],
  [
    '2026-11-09',
    [
      "GIFs: the GIF button by Stickers searches GIPHY, as in Signal, through Signal's proxy. A GIF you pick waits in the composer for a comment, and goes with a reply.",
      'Saved photos and files get a real name and extension (signal-2026-11-09-143005.jpg) instead of "attachment".',
    ],
  ],
  [
    '2026-11-06',
    [
      "Remind me: in a message's ⋯ menu, pick In 1 hour, In 3 hours, Tonight, Tomorrow or a time. It opens the chat at that message.",
      'Keyword alerts: words that still notify from a muted chat (Settings, Notifications).',
      'Translate a message right in your browser, where the browser can (Chrome). Nothing leaves your computer.',
      'Replying to one photo of an album is now a comment only.',
      'A reply to one photo can carry your own photos, GIFs, files, Immich photos or a sticker, like any reply.',
    ],
  ],
  [
    '2026-11-05',
    [
      'Immich: attach photos and videos straight from your own Immich server (the photos button by Contact). Your API key stays on your server.',
      'Reply to one photo of an album: open it and press Reply at the top. Your comment quotes the message and carries that photo.',
      'Nickname and note: give anyone your own name for them in their chat details. It syncs to your phone.',
      'People you linked to a phone contact in Backchannel for Android show that name and photo here too.',
      "What's New: this list, after each update. Reopen it in Settings, Appearance.",
      "Your own photo for anyone: pick one in a chat's details. Only you see it, and it beats their profile photo.",
      'Starred messages: star any message from its ⋯ menu, then find them all from the ★ above the chat list.',
      'Typing :) or <3 makes the emoji. Backspace right after takes it back.',
      'Double-click a message to react with your first reaction.',
    ],
  ],
  [
    '2026-11-03',
    [
      'Full markdown when you type or paste: * bullets, numbered lists, # headings, > quotes and code.',
      'Shift+Enter continues a list. List lines keep their indent in bubbles.',
    ],
  ],
  [
    '2026-11-02',
    [
      "Messages go out even when someone's safety number changed.",
      'Contact cards: see them and send your contacts.',
    ],
  ],
  [
    '2026-10-30',
    ['GIFs play in the chat.', 'Forwarding works again after Signal 8.36.'],
  ],
  [
    '2026-10-26',
    [
      'Block and unblock people from Settings.',
      "See an edited message's history.",
    ],
  ],
  [
    '2026-10-19',
    [
      'Chat folders, and an unread filter in search.',
      '"Safety number changed" notices.',
      'Contact photos from your phone, kept fresh.',
    ],
  ],
  [
    '2026-10-14',
    [
      'All media for a chat.',
      'Edit and @mention when forwarding, to any number of chats.',
      'Markdown shortcuts, and styled copy and paste.',
    ],
  ],
  [
    '2026-10-13',
    [
      'Typing indicators, the unread line, and search.',
      "Signal's chat menu, chat details and group management.",
      'Voice notes, new chats and new groups.',
      'Reply privately to someone in a group.',
      'Link previews, sticker replies and scheduled messages.',
      "Step through a message's photos.",
    ],
  ],
  [
    '2026-10-12',
    [
      'Text formatting, stickers and delivery ticks.',
      'Settings, your profile, the blocked list and emoji skin tone.',
    ],
  ],
  [
    '2026-10-10',
    [
      'Photos, reactions, replies, edits and deletes.',
      'Send files, forward without limits, polls, @mentions and the full emoji picker.',
    ],
  ],
];
const WHATS_NEW_KEY = 'whatsNewSeen';

function whatsNewSeen() {
  try {
    return localStorage.getItem(WHATS_NEW_KEY);
  } catch {
    return null;
  }
}

function openWhatsNew() {
  closePopovers();
  const seen = whatsNewSeen() ?? '';
  const day = new Intl.DateTimeFormat(undefined, {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
  $('whats-new-list').replaceChildren(
    ...WHATS_NEW.flatMap(([date, items]) => {
      const head = el('div', 'whats-new-day', day.format(new Date(date)));
      if (seen && date > seen) {
        head.append(el('span', 'new-badge', 'New'));
      }
      const list = el('ul');
      list.append(...items.map(text => el('li', null, text)));
      return [head, list];
    })
  );
  $('whats-new').hidden = false;
  try {
    localStorage.setItem(WHATS_NEW_KEY, WHATS_NEW[0][0]);
  } catch {
    // It shows again next time.
  }
}

function closeWhatsNew() {
  $('whats-new').hidden = true;
}

$('whats-new-close').append(icon('close'));
$('whats-new-close').addEventListener('click', closeWhatsNew);
$('whats-new').addEventListener('click', e => {
  if (e.target === $('whats-new')) {
    closeWhatsNew();
  }
});
if (whatsNewSeen() !== WHATS_NEW[0][0]) {
  openWhatsNew();
}

// --- contact cards (decision F41) -------------------------------------------

// A shared contact, as Signal's bubble shows it, with the numbers, emails
// and addresses its detail page lists, and Message when they're on Signal.
function renderContactCard(m) {
  const card = m.contact;
  const box = el('div', 'contact-card');
  const head = el('div', 'contact-card-head');
  if (card.hasAvatar) {
    const img = el('img', 'avatar');
    img.alt = '';
    img.style.width = img.style.height = '44px';
    img.src = `api/thumbnail?${new URLSearchParams({
      messageId: m.id,
      contact: '1',
      width: String(previewWidth(44)),
    })}`;
    head.append(img);
  } else {
    const blank = el(
      'span',
      'avatar contact-card-initials',
      initials(card.name ?? '')
    );
    blank.style.width = blank.style.height = '44px';
    head.append(blank);
  }
  const names = el('div', 'contact-card-names');
  names.append(el('span', 'title', card.name ?? 'Contact'));
  if (card.organization && card.organization !== card.name) {
    names.append(el('span', 'sub', card.organization));
  }
  head.append(names);
  box.append(head);
  const fields = [...card.numbers, ...card.emails, ...card.addresses];
  if (fields.length > 0) {
    const list = el('dl', 'contact-card-fields');
    for (const field of fields) {
      list.append(el('dt', null, field.label), el('dd', null, field.value));
    }
    box.append(list);
  }
  if (card.conversationId && card.conversationId !== selectedId) {
    const message = el('button', 'contact-card-message', 'Message');
    message.type = 'button';
    message.addEventListener('click', ev => {
      ev.stopPropagation();
      openPerson(card.conversationId, { title: card.name ?? 'Contact' });
    });
    box.append(message);
  }
  return box;
}

let contactCandidates = [];

async function openContactChooser() {
  if (!selectedId) {
    return;
  }
  let contacts = [];
  try {
    ({ contacts } = await api('api/contacts'));
  } catch (error) {
    toast(`Couldn't load contacts (${error.code ?? error.message}).`);
    return;
  }
  contactCandidates = contacts
    .filter(c => !c.noteToSelf)
    .map(c => ({ ...contactAsChat(c), match: c }))
    .sort((a, b) => displayTitle(a).localeCompare(displayTitle(b)));
  $('contact-chooser-search').value = '';
  renderContactChooser();
  $('contact-chooser').hidden = false;
  $('contact-chooser-search').focus();
}

function closeContactChooser() {
  $('contact-chooser').hidden = true;
  contactCandidates = [];
}

function renderContactChooser() {
  const query = $('contact-chooser-search').value.trim();
  const found = contactCandidates.filter(c => matchesContact(c.match, query));
  $('contact-chooser-list').replaceChildren(
    ...(found.length === 0
      ? [el('li', 'sub', 'No contacts')]
      : found.map(c => {
          const li = el('li');
          li.append(
            conversationAvatar(c, 36),
            el('span', 'title', displayTitle(c))
          );
          li.addEventListener('click', () => {
            if (
              confirm(`Send ${displayTitle(c)}'s contact card to this chat?`)
            ) {
              closeContactChooser();
              sendContactCard(c.id);
            }
          });
          return li;
        }))
  );
}

// The card Signal's Share contact dialog makes: name, photo and phone
// number; their nickname and your note about them stay private.
async function sendContactCard(contactConversationId) {
  const conversationId = selectedId;
  if (!conversationId) {
    return;
  }
  $('send-error').hidden = true;
  try {
    await api('api/sendContact', { conversationId, contactConversationId });
    $('messages').scrollTop = $('messages').scrollHeight;
  } catch (error) {
    showError(
      SEND_ERRORS[error.reason] ?? `Not sent (${error.code ?? error.message}).`
    );
  }
}

$('contact-open').append(icon('contact'));
$('contact-open').addEventListener('click', openContactChooser);
$('contact-chooser-close').append(icon('close'));
$('contact-chooser-close').addEventListener('click', closeContactChooser);
$('contact-chooser-search').addEventListener('input', renderContactChooser);

$('block-chooser-close').append(icon('close'));
$('block-chooser-close').addEventListener('click', closeBlockChooser);
$('block-chooser-search').addEventListener('input', renderBlockChooser);

async function changeSetting(key, value) {
  try {
    ({ settings: signalSettings } = await api('api/settings', { key, value }));
    if (key === 'emojiSkinTone') {
      emojiCatalog = null;
    }
  } catch (error) {
    toast(`Not changed (${error.code ?? error.message}).`);
  }
  renderSettings();
}

// The page's theme: Signal's light or dark, or the system's.
function pageTheme() {
  try {
    return localStorage.getItem('theme') ?? 'system';
  } catch {
    return 'system';
  }
}

// The stylesheet's dark rules, by their original media query.
const darkRuleMedia = new WeakMap();

function applyTheme(theme) {
  document.documentElement.style.colorScheme =
    theme === 'system' ? 'light dark' : theme;
  for (const sheet of document.styleSheets) {
    let rules;
    try {
      rules = sheet.cssRules;
    } catch {
      continue;
    }
    for (const rule of rules) {
      if (!(rule instanceof CSSMediaRule)) {
        continue;
      }
      if (!darkRuleMedia.has(rule)) {
        darkRuleMedia.set(rule, rule.media.mediaText);
      }
      const media = darkRuleMedia.get(rule);
      if (!media.includes('prefers-color-scheme: dark')) {
        continue;
      }
      // The dark rules apply always, never, or as the system says.
      rule.media.mediaText =
        theme === 'dark' ? 'all' : theme === 'light' ? 'not all' : media;
    }
  }
}

function setPageTheme(theme) {
  try {
    localStorage.setItem('theme', theme);
  } catch {
    // Storage blocked; the theme still applies until reload.
  }
  applyTheme(theme);
  renderSettings();
}

function importContactsButton() {
  const button = el('button', 'setting-button', 'Import now');
  button.type = 'button';
  button.addEventListener('click', () => importContacts(button));
  return button;
}

function settingRow(label, description, control) {
  const row = el('div', 'setting-row');
  const text = el('div', 'setting-text');
  text.append(el('div', 'setting-label', label));
  if (description) {
    text.append(el('div', 'setting-desc', description));
  }
  row.append(text, control);
  return row;
}

function settingSwitch(checked, onChange, disabled = false) {
  const input = el('input', 'switch');
  input.type = 'checkbox';
  input.setAttribute('role', 'switch');
  input.checked = checked;
  input.disabled = disabled;
  input.addEventListener('change', () => onChange(input.checked));
  return input;
}

function settingSelect(value, choices, onChange, disabled = false) {
  const select = el('select', 'setting-select');
  for (const [v, label] of choices) {
    const option = el('option', '', label);
    option.value = String(v);
    option.selected = String(v) === String(value);
    select.append(option);
  }
  select.disabled = disabled;
  select.addEventListener('change', () => onChange(select.value));
  return select;
}

function skinTonePicker(value, onPick) {
  const row = el('div', 'tone-picker');
  for (const [tone, hand, label] of SKIN_TONE_HANDS) {
    const b = el('button', `tone${tone === value ? ' active' : ''}`);
    b.type = 'button';
    b.title = label;
    b.setAttribute('aria-label', label);
    b.setAttribute('aria-pressed', String(tone === value));
    b.append(el('span', 'emoji', hand));
    b.addEventListener('click', ev => {
      ev.stopPropagation();
      onPick(tone);
    });
    row.append(b);
  }
  return row;
}

function storiesButton(enabled, onChange) {
  const b = el(
    'button',
    `setting-button${enabled ? ' danger' : ''}`,
    enabled ? 'Turn off stories' : 'Turn on stories'
  );
  b.type = 'button';
  b.addEventListener('click', () => {
    if (
      enabled &&
      !confirm(
        'You will no longer be able to share or view stories. Story updates you have recently shared will also be deleted.'
      )
    ) {
      return;
    }
    onChange(!enabled);
  });
  return b;
}

function settingsSections() {
  const s = signalSettings;
  const set = (key, value) => changeSetting(key, value);
  const sections = [];
  if (signalProfile) {
    sections.push({ id: 'profile', title: 'Profile', rows: profileRows });
  }
  sections.push({
    id: 'appearance',
    title: 'Appearance',
    rows: () => [
      settingRow(
        'Theme',
        'For this page. Signal on your phone keeps its own.',
        settingSelect(
          pageTheme(),
          [
            ['system', 'System'],
            ['light', 'Light'],
            ['dark', 'Dark'],
          ],
          setPageTheme
        )
      ),
      settingRow(
        'Time format',
        'For this page.',
        settingSelect(
          timeFormat(),
          [
            ['system', 'System'],
            ['h12', '12-hour'],
            ['h23', '24-hour'],
          ],
          setTimeFormat
        )
      ),
      settingRow(
        "What's new",
        'Everything added to Backchannel, newest first.',
        (() => {
          const open = el('button', 'setting-button', 'Show');
          open.type = 'button';
          open.addEventListener('click', openWhatsNew);
          return open;
        })()
      ),
    ],
  });
  if (immichConnected) {
    sections.push({ id: 'immich', title: 'Immich', rows: immichSettingsRows });
  }
  if (!s) {
    return sections;
  }
  sections.push(
    {
      id: 'chats',
      title: 'Chats',
      rows: () => [
        settingRow(
          'Default emoji skin tone',
          'Used for emoji with skin tones in the emoji picker.',
          skinTonePicker(s.emojiSkinTone, tone => set('emojiSkinTone', tone))
        ),
        settingRow(
          'Generate link previews',
          'Retrieve link previews directly from websites for messages you send. Applies to all your devices.',
          settingSwitch(s.linkPreviews, v => set('linkPreviews', v))
        ),
        settingRow(
          'Sent media quality',
          'High quality sends photos and videos at full resolution.',
          settingSelect(
            s.sentMediaQuality,
            [
              ['standard', 'Standard'],
              ['high', 'High'],
            ],
            v => set('sentMediaQuality', v)
          )
        ),
        settingRow(
          'Keep muted chats archived',
          'Muted chats that are archived will remain archived when a new message arrives.',
          settingSwitch(s.keepMutedChatsArchived, v =>
            set('keepMutedChatsArchived', v)
          )
        ),
        settingRow(
          'Blur photos and videos',
          "In every chat, until you click them. A chat's ⋯ menu blurs just that chat. Only on this page.",
          settingSwitch(viewPrefs.blurAll, v =>
            saveViewPrefs({ ...viewPrefs, blurAll: v })
          )
        ),
        settingRow(
          'Auto-reply',
          'Answers a new message in a 1:1 chat with your text below. Sent from the server, even with this page closed.',
          settingSwitch(autoReplySettings.enabled, v =>
            saveAutoReply({ enabled: v })
          )
        ),
        settingRow('Auto-reply message', '', autoReplyText()),
        settingRow(
          'Auto-reply again after',
          'Each chat gets one auto-reply in this time.',
          settingSelect(
            autoReplySettings.cooldownHours,
            [
              [0, 'Every message'],
              [1, '1 hour'],
              [12, '12 hours'],
              [24, '1 day'],
            ],
            v => saveAutoReply({ cooldownHours: Number(v) })
          )
        ),
        settingRow(
          'Save received photos and videos',
          "To your Immich, from every chat except archived or muted groups. A chat's ⋯ menu turns it on or off for that chat. Needs Immich connected (Attach, Immich).",
          settingSwitch(autoSaveSettings.all, v =>
            saveAutoSave({ ...autoSaveSettings, all: v })
          )
        ),
        settingRow(
          'Import contacts',
          "Import all Signal groups and contacts from your phone, with the photos in your phone's contacts.",
          importContactsButton()
        ),
      ],
    },
    {
      id: 'notifications',
      title: 'Notifications',
      rows: () => [
        settingRow(
          'Notification content',
          'What this page shows when a message arrives.',
          settingSelect(
            s.notificationContent,
            [
              ['message', 'Name, content, and actions'],
              ['name', 'Name only'],
              ['count', 'No name or content'],
              ['off', 'Off'],
            ],
            v => set('notificationContent', v)
          )
        ),
        settingRow(
          'Notification sound',
          "Play Signal's sound with each notification.",
          settingSwitch(s.notificationSound, v => set('notificationSound', v))
        ),
        settingRow(
          'Keyword alerts',
          'A message in a muted chat with one of these words still notifies on this page. Whole words, any case. Backchannel for Android has its own list.',
          keywordsInput()
        ),
        settingRow(
          'Reaction notifications',
          'Notify when someone reacts to your messages. Applies to all your devices.',
          settingSwitch(s.reactionNotifications, v =>
            set('reactionNotifications', v)
          )
        ),
      ],
    },
    {
      id: 'privacy',
      title: 'Privacy',
      rows: () => [
        settingRow(
          'Read receipts',
          "If read receipts are disabled, you won't be able to see read receipts from others. Applies to all your devices.",
          settingSwitch(s.readReceipts, v => set('readReceipts', v))
        ),
        settingRow(
          'Typing indicators',
          "If typing indicators are disabled, you won't be able to see typing indicators from others. Applies to all your devices.",
          settingSwitch(s.typingIndicators, v => set('typingIndicators', v))
        ),
        settingRow(
          'Default timer for new chats',
          'Set a default disappearing message timer for all new chats started by you.',
          settingSelect(
            s.disappearingMessagesSeconds,
            DISAPPEARING_CHOICES.some(
              ([v]) => v === s.disappearingMessagesSeconds
            )
              ? DISAPPEARING_CHOICES
              : [
                  ...DISAPPEARING_CHOICES,
                  [s.disappearingMessagesSeconds, 'Custom (set in Signal)'],
                ],
            v => set('disappearingMessagesSeconds', Number(v))
          )
        ),
        settingRow(
          'Who can see my phone number',
          'Applies to all your devices.',
          settingSelect(
            s.phoneNumberSharing,
            [
              ['everybody', 'Everyone'],
              ['nobody', 'Nobody'],
            ],
            v => set('phoneNumberSharing', v)
          )
        ),
        settingRow(
          'Who can find me by number',
          s.phoneNumberSharing === 'everybody'
            ? 'Everyone can, while everyone can see your number.'
            : 'Applies to all your devices.',
          settingSelect(
            s.phoneNumberDiscoverable ? 'everybody' : 'nobody',
            [
              ['everybody', 'Everyone'],
              ['nobody', 'Nobody'],
            ],
            v => set('phoneNumberDiscoverable', v === 'everybody'),
            s.phoneNumberSharing === 'everybody'
          )
        ),
        settingRow(
          'Show status icon',
          'Show an icon in message details when messages were delivered using sealed sender. Applies to all your devices.',
          settingSwitch(s.sealedSenderIndicators, v =>
            set('sealedSenderIndicators', v)
          )
        ),
        settingRow(
          'Stories',
          s.storiesEnabled
            ? 'Turning stories off deletes the stories you shared, and you will no longer share or view them. Applies to all your devices.'
            : 'Stories are off. Applies to all your devices.',
          storiesButton(s.storiesEnabled, v => set('storiesEnabled', v))
        ),
      ],
    },
    {
      id: 'blocked',
      title: 'Blocked',
      rows: () => [
        el(
          'p',
          'setting-note',
          "Blocked people and groups can't message or call you."
        ),
        ...(canManageChats() ? [addBlockedButton()] : []),
        ...blockedRows(s.blocked ?? []),
      ],
    },
    {
      id: 'data',
      title: 'Data usage',
      rows: () => [
        el(
          'div',
          'setting-heading',
          'Media auto-download (on the computer running Signal)'
        ),
        ...[
          ['photos', 'Images'],
          ['videos', 'Videos'],
          ['audio', 'Audio'],
          ['documents', 'Documents'],
        ].map(([kind, label]) =>
          settingRow(
            label,
            null,
            settingSwitch(s.autoDownload[kind], v =>
              set('autoDownload', { ...s.autoDownload, [kind]: v })
            )
          )
        ),
      ],
    }
  );
  sections.push({
    id: 'elsewhere',
    title: 'In Signal on your phone',
    rows: () => [
      el(
        'p',
        'setting-note',
        'Linked devices, backups, changing your number and deleting data stay in Signal itself, so one click in a browser tab can never lock you out.'
      ),
    ],
  });
  return sections;
}

// Albums in the Immich picker's main search (decision F78): unticked ones
// are left out of it but can still be opened and searched inside.
function immichSettingsRows() {
  const note = el(
    'p',
    'setting-note',
    "Untick an album to keep its photos out of the Immich picker's search. You can still open it under Albums and search inside it."
  );
  const filter = el('input', 'setting-input');
  filter.type = 'search';
  filter.placeholder = 'Filter albums';
  const list = el('div', 'immich-album-list');
  list.append(el('p', 'sub', 'Loading…'));
  let albums = [];
  let hidden = new Set();
  let prefixes = [];
  const draw = () => {
    const query = filter.value.trim().toLocaleLowerCase();
    list.replaceChildren(
      ...albums
        .filter(a => !query || a.name.toLocaleLowerCase().includes(query))
        .map(a => {
          const byPrefix = prefixes.some(p => a.name.startsWith(p));
          const toggle = settingSwitch(
            !hidden.has(a.id) && !byPrefix,
            async on => {
              const next = new Set(hidden);
              if (on) {
                next.delete(a.id);
              } else {
                next.add(a.id);
              }
              try {
                const saved = await api('api/immich/hiddenAlbums', {
                  albumIds: [...next],
                });
                hidden = new Set(saved.albumIds);
              } catch (error) {
                toast(immichError(error));
              }
              draw();
            },
            byPrefix
          );
          return settingRow(
            a.name || 'Untitled album',
            `${a.count} item${a.count === 1 ? '' : 's'}${byPrefix ? ' · left out by its name' : ''}`,
            toggle
          );
        })
    );
  };
  filter.addEventListener('input', draw);
  // Name prefixes, so new sub-albums are left out too.
  const prefixInput = el('input', 'setting-input');
  prefixInput.placeholder = 'e.g. 500., 510.';
  const prefixRow = settingRow(
    'Also leave out albums starting with',
    'Comma-separated. New albums with these names are left out by themselves.',
    prefixInput
  );
  prefixInput.addEventListener('change', async () => {
    const next = prefixInput.value
      .split(',')
      .map(p => p.trim())
      .filter(Boolean);
    try {
      const saved = await api('api/immich/hiddenAlbums', { prefixes: next });
      prefixes = saved.prefixes;
      prefixInput.value = prefixes.join(', ');
      draw();
      toast('Saved.');
    } catch (error) {
      toast(immichError(error));
    }
  });
  Promise.all([api('api/immich/albums'), api('api/immich/hiddenAlbums')])
    .then(([{ albums: all }, saved]) => {
      albums = [...all].sort((a, b) => a.name.localeCompare(b.name));
      hidden = new Set(saved.albumIds);
      prefixes = saved.prefixes;
      prefixInput.value = prefixes.join(', ');
      draw();
    })
    .catch(error => {
      list.replaceChildren(el('p', 'sub', immichError(error)));
    });
  return [note, prefixRow, filter, list];
}

function renderSettings() {
  if ($('settings').hidden) {
    return;
  }
  const sections = settingsSections();
  const current =
    sections.find(section => section.id === settingsSection) ?? sections[0];
  $('settings-nav').replaceChildren(
    ...sections.map(section => {
      const b = el(
        'button',
        `settings-tab${section === current ? ' active' : ''}`,
        section.title
      );
      b.type = 'button';
      b.addEventListener('click', () => {
        settingsSection = section.id;
        renderSettings();
      });
      return b;
    })
  );
  const page = $('settings-page');
  page.replaceChildren(
    el('h2', 'settings-heading', current.title),
    ...current.rows()
  );
  if (!signalSettings && canManageSettings()) {
    page.append(el('p', 'setting-note', "Couldn't load Signal's settings."));
  } else if (!canManageSettings()) {
    page.append(
      el(
        'p',
        'setting-note',
        "Signal's own settings appear here once this page is allowed to manage them (Signal asks when the helper reconnects)."
      )
    );
  }
}

async function openSettings() {
  closePopovers();
  $('settings').hidden = false;
  renderSettings();
  await Promise.all([loadSettings(), loadProfile()]);
  renderSettings();
}

function closeSettings() {
  $('settings').hidden = true;
}

// --- stickers -------------------------------------------------------------------

// As Signal's sticker picker: Recently used, then each installed pack, and a
// sticker is sent as soon as it is picked.
const STICKER_CELL_PX = 72;
let stickerTab = null;

function stickerImageUrl(packId, stickerId, size) {
  const params = new URLSearchParams({
    packId,
    stickerId: String(stickerId),
    width: String(Math.round(size * (window.devicePixelRatio || 1))),
  });
  return `api/stickerImage?${params}`;
}

function stickerImage(packId, stickerId, size, label) {
  const img = el('img', 'sticker-img');
  img.loading = 'lazy';
  img.alt = label ?? '';
  img.src = stickerImageUrl(packId, stickerId, size);
  return img;
}

async function sendSticker(packId, stickerId) {
  const conversationId = selectedId;
  if (!conversationId) {
    return;
  }
  closePopovers();
  $('send-error').hidden = true;
  try {
    // A pending reply goes with the sticker, as Signal's composer does
    // behind its sticker-reply switch.
    const quote = replyTo && !editing ? replyTo : null;
    await api('api/sendSticker', {
      conversationId,
      packId,
      stickerId,
      ...(quote ? { quoteMessageId: quote.id } : {}),
    });
    if (quote && replyTo === quote) {
      cancelReply();
    }
    $('messages').scrollTop = $('messages').scrollHeight;
  } catch (error) {
    if (await confirmSafetyNumbers(error, conversationId)) {
      await sendSticker(packId, stickerId);
      return;
    }
    showError(
      SEND_ERRORS[error.reason] ?? `Not sent (${error.code ?? error.message}).`
    );
  }
}

// Signal 8.36's favorite stickers (decision F61): a Favorites tab; add or
// remove one from a sticker's full-size view (F62) or a sticker message's
// ⋯ menu. Signal syncs them to your phone.
let stickerFavorites = new Set();
let stickerFavoritesEnabled = false;

function noteStickerData(data) {
  stickerFavoritesEnabled = data.favoritesEnabled === true;
  stickerFavorites = new Set(
    (data.favorites ?? []).map(f => `${f.packId}:${f.stickerId}`)
  );
}

async function loadStickerFavorites() {
  try {
    noteStickerData(await api('api/stickers'));
  } catch {
    // The picker loads them again when it opens.
  }
}

async function setStickerFavorite(packId, stickerId, favorite) {
  try {
    await api('api/stickerFavorite', { packId, stickerId, favorite });
  } catch (error) {
    toast(
      error.code === 'PRECONDITION_FAILED'
        ? "Signal doesn't offer favorite stickers yet."
        : `Couldn't change favorites (${error.code ?? error.message}).`
    );
    return false;
  }
  const key = `${packId}:${stickerId}`;
  if (favorite) {
    stickerFavorites.add(key);
  } else {
    stickerFavorites.delete(key);
  }
  toast(favorite ? 'Added to favorites' : 'Removed from favorites');
  return true;
}

// A sticker at full window size (decision F62): long-press or right-click
// one in the picker. Send it, or add it to or remove it from favorites.
function openStickerPreview(st, onPick) {
  if (document.querySelector('.sticker-preview')) {
    return;
  }
  const overlay = el('div', 'sticker-preview');
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-label', 'Sticker');
  const img = el('img', 'sticker-preview-img');
  img.alt = st.emoji ?? 'Sticker';
  img.src = stickerImageUrl(st.packId, st.id, 512);
  const bar = el('div', 'sticker-preview-bar');
  const close = () => {
    overlay.remove();
    document.removeEventListener('keydown', onKey, true);
  };
  const onKey = ev => {
    if (ev.key === 'Escape') {
      ev.stopPropagation();
      close();
    }
  };
  const send = el('button', 'setting-button primary', 'Send');
  send.type = 'button';
  send.addEventListener('click', ev => {
    ev.stopPropagation();
    close();
    closePopovers();
    onPick(st.packId, st.id);
  });
  bar.append(send);
  if (stickerFavoritesEnabled) {
    const key = `${st.packId}:${st.id}`;
    const fav = el('button', 'setting-button');
    fav.type = 'button';
    const label = () => {
      fav.textContent = stickerFavorites.has(key)
        ? 'Remove from favorites'
        : 'Add to favorites';
    };
    label();
    fav.addEventListener('click', async ev => {
      ev.stopPropagation();
      await setStickerFavorite(st.packId, st.id, !stickerFavorites.has(key));
      label();
    });
    bar.append(fav);
  }
  const done = el('button', 'setting-button', 'Close');
  done.type = 'button';
  done.addEventListener('click', ev => {
    ev.stopPropagation();
    close();
  });
  bar.append(done);
  overlay.append(img, bar);
  // A click outside the sticker closes it; the picker stays open.
  overlay.addEventListener('click', ev => {
    ev.stopPropagation();
    if (ev.target === overlay) {
      close();
    }
  });
  overlay.addEventListener('pointerdown', ev => ev.stopPropagation());
  document.addEventListener('keydown', onKey, true);
  document.body.append(overlay);
  send.focus();
}

// Signal's Stickers screen (decision F65): installed packs, the Signal
// artist series and packs received in messages, to add, remove or hide.
async function openStickerManager() {
  closePopovers();
  document.querySelector('.sticker-manager')?.remove();
  const overlay = el('div', 'sticker-manager');
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-label', 'Stickers');
  const panel = el('div', 'sticker-manager-panel');
  const head = el('div', 'sticker-manager-head');
  const closeButton = el('button', 'icon-button');
  closeButton.type = 'button';
  closeButton.title = 'Close';
  closeButton.setAttribute('aria-label', 'Close');
  closeButton.append(icon('close'));
  head.append(el('h2', null, 'Stickers'), closeButton);
  const list = el('div', 'sticker-manager-list');
  panel.append(head, list);
  overlay.append(panel);
  const close = () => {
    overlay.remove();
    document.removeEventListener('keydown', onKey, true);
  };
  const onKey = ev => {
    if (ev.key === 'Escape') {
      ev.stopPropagation();
      close();
    }
  };
  closeButton.addEventListener('click', close);
  overlay.addEventListener('click', ev => {
    if (ev.target === overlay) {
      close();
    }
  });
  document.addEventListener('keydown', onKey, true);
  document.body.append(overlay);

  const change = async (pack, action, done) => {
    try {
      await api('api/stickerPack', { packId: pack.id, action });
    } catch (error) {
      toast(`Not changed (${error.code ?? error.message}).`);
      return;
    }
    toast(done);
    // Signal applies it in a moment; then show the lists again.
    setTimeout(render, 600);
  };
  const row = (pack, { hidable = false } = {}) => {
    const item = el('div', 'sticker-manager-row');
    if (pack.coverStickerId !== null) {
      const cover = stickerImage(pack.id, pack.coverStickerId, 48, '');
      // A cover Signal hasn't fetched yet: leave the space empty.
      cover.addEventListener('error', () => {
        cover.style.visibility = 'hidden';
      });
      item.append(cover);
    } else {
      item.append(el('span', 'sticker-manager-nocover'));
    }
    const text = el('div', 'sticker-manager-text');
    text.append(
      el('span', 'sticker-manager-title', pack.title || 'Sticker pack'),
      el(
        'span',
        'sub',
        `${pack.author ? `${pack.author} · ` : ''}${pack.stickerCount} sticker${pack.stickerCount === 1 ? '' : 's'}`
      )
    );
    item.append(text);
    const button = (label, action, done, confirmText) => {
      const b = el('button', 'setting-button', label);
      b.type = 'button';
      b.addEventListener('click', () => {
        if (confirmText && !window.confirm(confirmText)) {
          return;
        }
        change(pack, action, done);
      });
      item.append(b);
    };
    if (pack.installed) {
      button(
        'Remove',
        'uninstall',
        'Sticker pack removed.',
        !pack.blessed
          ? "Remove this sticker pack? You can't add it again without a link or sticker message."
          : null
      );
    } else {
      button('Add', 'install', 'Sticker pack added.');
    }
    if (hidable) {
      button(
        'Hide',
        'hide',
        'Sticker pack hidden.',
        "Hide this sticker pack? You can't add it again without a link or sticker message."
      );
    }
    return item;
  };
  const section = (title, packs, empty, options) => {
    list.append(el('h3', 'sticker-manager-section', title));
    if (packs.length === 0) {
      list.append(el('p', 'sub', empty));
    }
    for (const pack of packs) {
      list.append(row(pack, options));
    }
  };
  async function render() {
    if (!overlay.isConnected) {
      return;
    }
    let data;
    try {
      data = await api('api/stickerManager');
    } catch (error) {
      list.replaceChildren(
        el(
          'p',
          'sub',
          `Couldn't load stickers (${error.code ?? error.message}).`
        )
      );
      return;
    }
    list.replaceChildren();
    const blessed = new Set(data.blessed.map(p => p.id));
    section(
      'Installed stickers',
      data.installed.map(p => ({ ...p, blessed: blessed.has(p.id) })),
      'No stickers installed.'
    );
    section(
      'Signal artist series',
      data.blessed.map(p => ({ ...p, blessed: true })),
      'No Signal artist series sticker packs.'
    );
    section(
      'Stickers you received',
      data.received,
      'Stickers from messages you receive will show up here.',
      { hidable: data.hidingEnabled }
    );
  }
  list.append(el('p', 'sub', 'Loading…'));
  await render();
}

async function openStickerPicker(anchorElement, onPick = sendSticker) {
  const anchor = anchorElement.getBoundingClientRect();
  let data;
  try {
    data = await api('api/stickers');
  } catch (error) {
    toast(`Couldn't load stickers (${error.code ?? error.message}).`);
    return;
  }
  noteStickerData(data);
  closePopovers();
  const picker = $('sticker-picker');
  const tabs = el('div', 'sticker-tabs');
  const title = el('div', 'emoji-section-title');
  const grid = el('div', 'sticker-grid');
  const body = el('div', 'emoji-body');
  body.append(title, grid);

  const sources = [];
  if (stickerFavoritesEnabled && data.favorites.length > 0) {
    sources.push({
      key: 'favorites',
      title: 'Favorites',
      stickers: data.favorites.map(f => ({
        packId: f.packId,
        id: f.stickerId,
        emoji: f.emoji,
      })),
    });
  }
  if (data.recents.length > 0) {
    sources.push({
      key: 'recent',
      title: 'Recently used',
      stickers: data.recents.map(r => ({
        packId: r.packId,
        id: r.stickerId,
        emoji: r.emoji,
      })),
    });
  }
  for (const pack of data.packs) {
    sources.push({
      key: pack.id,
      title: pack.author ? `${pack.title} · ${pack.author}` : pack.title,
      pack,
      stickers: pack.stickers.map(st => ({ ...st, packId: pack.id })),
    });
  }

  const show = source => {
    stickerTab = source.key;
    title.textContent = source.title;
    grid.replaceChildren(
      ...source.stickers.map(st => {
        const cell = el('button', 'sticker-cell');
        cell.type = 'button';
        cell.title = st.emoji ?? '';
        cell.append(stickerImage(st.packId, st.id, STICKER_CELL_PX, st.emoji));
        cell.addEventListener('click', ev => {
          ev.stopPropagation();
          closePopovers();
          onPick(st.packId, st.id);
        });
        // Long-press or right-click: see it full size (decision F62).
        let held = false;
        let holdTimer = null;
        cell.addEventListener('pointerdown', () => {
          held = false;
          holdTimer = setTimeout(() => {
            held = true;
            openStickerPreview(st, onPick);
          }, 450);
        });
        for (const type of ['pointerup', 'pointerleave', 'pointercancel']) {
          cell.addEventListener(type, () => clearTimeout(holdTimer));
        }
        cell.addEventListener(
          'click',
          ev => {
            if (held) {
              held = false;
              ev.stopImmediatePropagation();
            }
          },
          true
        );
        cell.addEventListener('contextmenu', ev => {
          ev.preventDefault();
          ev.stopPropagation();
          clearTimeout(holdTimer);
          openStickerPreview(st, onPick);
        });
        return cell;
      })
    );
    body.scrollTop = 0;
    for (const tab of tabs.children) {
      tab.classList.toggle('active', tab.dataset.key === source.key);
    }
  };

  for (const source of sources) {
    const tab = el('button', 'sticker-tab');
    tab.type = 'button';
    tab.dataset.key = source.key;
    tab.title = source.title;
    tab.setAttribute('aria-label', source.title);
    if (source.pack) {
      const cover = source.pack.coverStickerId ?? source.stickers[0]?.id;
      if (cover !== undefined) {
        const img = stickerImage(source.pack.id, cover, 28, '');
        // A cover Signal hasn't fetched yet: the first sticker instead.
        const first = source.stickers[0]?.id;
        img.addEventListener(
          'error',
          () => {
            if (first !== undefined && first !== cover) {
              img.src = stickerImageUrl(source.pack.id, first, 28);
            }
          },
          { once: true }
        );
        tab.append(img);
      }
    } else {
      tab.append(icon(source.key === 'favorites' ? 'star' : 'cat-recent'));
    }
    tab.addEventListener('click', ev => {
      ev.stopPropagation();
      show(source);
    });
    tabs.append(tab);
  }
  // Signal's sticker picker has the Stickers screen at the end (F65).
  const manage = el('button', 'sticker-tab sticker-manage');
  manage.type = 'button';
  manage.title = 'Manage stickers';
  manage.setAttribute('aria-label', 'Manage stickers');
  manage.append(icon('settings'));
  manage.addEventListener('click', ev => {
    ev.stopPropagation();
    openStickerManager();
  });
  tabs.append(manage);

  if (sources.length === 0) {
    const none = el('div', 'emoji-none', 'No sticker packs installed. ');
    const add = el('button', 'link-button', 'Add some');
    add.type = 'button';
    add.addEventListener('click', ev => {
      ev.stopPropagation();
      openStickerManager();
    });
    none.append(add);
    picker.replaceChildren(none);
  } else {
    picker.replaceChildren(body, tabs);
    show(sources.find(source => source.key === stickerTab) ?? sources[0]);
  }
  placePopover(picker, anchor);
}

// --- GIFs (decision F54) ------------------------------------------------------

// Signal's GIF picker: Giphy's trending GIFs, or a search, through Signal's
// proxy. A GIF you pick becomes an attachment (an MP4 that Signal sends with
// its GIF flag), so it can take a comment and goes with a reply, as in
// Signal. onPick gets the File.
const GIF_SEARCH_DELAY_MS = 300;

function gifUrl(url) {
  return `api/gif?${new URLSearchParams({ url })}`;
}

async function openGifPicker(anchorElement, onPick) {
  const anchor = anchorElement.getBoundingClientRect();
  closePopovers();
  const picker = $('gif-picker');
  const search = el('input', 'emoji-search');
  search.type = 'search';
  search.placeholder = 'Search GIPHY';
  search.setAttribute('aria-label', 'Search GIFs');
  const body = el('div', 'emoji-body');
  const grid = el('div', 'gif-grid');
  const status = el('p', 'sub');
  body.append(grid, status);
  const credit = el('div', 'gif-credit', 'Powered by GIPHY');
  picker.replaceChildren(search, body, credit);
  const state = { query: '', next: 0, loading: false, onPick, timer: null };
  gifPicker = state;

  const load = async reset => {
    if (state.loading || (!reset && state.next === null)) {
      return;
    }
    state.loading = true;
    const query = state.query;
    if (reset) {
      state.next = 0;
      grid.replaceChildren();
    }
    status.textContent = 'Loading…';
    let data;
    try {
      data = await api(
        `api/gifs?${new URLSearchParams({
          q: query,
          ...(state.next ? { offset: String(state.next) } : {}),
        })}`
      );
    } catch (error) {
      state.loading = false;
      if (gifPicker === state) {
        status.textContent = `Couldn't load GIFs (${error.code ?? error.message}).`;
      }
      return;
    }
    state.loading = false;
    if (gifPicker !== state || query !== state.query) {
      return;
    }
    state.next = data.next;
    for (const gif of data.gifs) {
      const cell = el('button', 'gif-cell');
      cell.type = 'button';
      cell.title = gif.title;
      cell.setAttribute('aria-label', gif.title || 'GIF');
      const video = el('video');
      video.muted = true;
      video.loop = true;
      video.autoplay = true;
      video.playsInline = true;
      video.width = gif.preview.width;
      video.height = gif.preview.height;
      video.src = gifUrl(gif.preview.url);
      cell.append(video);
      cell.addEventListener('click', ev => {
        ev.stopPropagation();
        pickGif(state, gif, cell);
      });
      grid.append(cell);
    }
    status.textContent = grid.children.length === 0 ? 'No GIFs found.' : '';
  };

  search.addEventListener('input', () => {
    clearTimeout(state.timer);
    state.timer = setTimeout(() => {
      state.query = search.value.trim();
      load(true);
    }, GIF_SEARCH_DELAY_MS);
  });
  body.addEventListener('scroll', () => {
    if (body.scrollTop + body.clientHeight > body.scrollHeight - 200) {
      load(false);
    }
  });
  placePopover(picker, anchor);
  search.focus();
  await load(true);
}

async function pickGif(state, gif, cell) {
  cell.classList.add('busy');
  try {
    const res = await fetch(gifUrl(gif.original.url));
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const file = new File([await res.blob()], 'gif.mp4', {
      type: 'video/mp4',
    });
    file.isGif = true;
    if (gifPicker === state) {
      closePopovers();
    }
    state.onPick(file);
  } catch (error) {
    toast(`Couldn't get that GIF (${error.code ?? error.message}).`);
    cell.classList.remove('busy');
  }
}

// The composer's emoji button inserts at the cursor.
function insertEmoji(e) {
  insertPlain(e);
  // Into Signal's recently used list, as its own picker does.
  api('api/emojiUsed', { emoji: e }).catch(() => {});
}

async function sendReaction(m, emoji, remove) {
  try {
    await api('api/react', { messageId: m.id, emoji, remove });
  } catch (error) {
    if (await confirmSafetyNumbers(error, m.conversationId)) {
      await sendReaction(m, emoji, remove);
      return;
    }
    toast(
      SEND_ERRORS[error.reason] ??
        `Couldn't react (${error.code ?? error.message}).`
    );
  }
}

// --- safety numbers (decision F35) -------------------------------------------

// When Signal refuses a send because someone's safety number changed, show
// who, as Signal's dialog does. Resolves true once the user chose "Send
// anyway" and Signal accepted the new numbers; the caller then tries again.
let safetyAnswer = null;

async function confirmSafetyNumbers(error, conversationId) {
  if (
    error?.reason !== 'untrustedIdentity' ||
    !conversationId ||
    !capabilities.includes('identity.manage')
  ) {
    return false;
  }
  let contacts;
  try {
    ({ contacts } = await api(
      `api/safetyNumbers?${new URLSearchParams({ conversationId })}`
    ));
  } catch {
    return false;
  }
  if (contacts.length === 0) {
    // Accepted elsewhere in the meantime.
    return true;
  }
  const names = contacts.map(c => c.title);
  $('safety-text').textContent =
    (contacts.length === 1
      ? `${names[0]}'s safety number has changed.`
      : 'These people have new safety numbers.') +
    ' This usually means they reinstalled Signal or got a new phone. You can verify it in Signal on your phone, or send anyway.';
  $('safety-list').replaceChildren(
    ...contacts.map(c => {
      const li = el('li');
      li.append(
        avatar(c.conversationId, conversations.get(c.conversationId) ?? c, 32),
        el('span', '', c.title)
      );
      return li;
    })
  );
  $('safety').hidden = false;
  $('safety-send').focus();
  const send = await new Promise(resolve => {
    safetyAnswer = resolve;
  });
  $('safety').hidden = true;
  if (!send) {
    return false;
  }
  try {
    await api('api/safetyNumbers/accept', {
      conversationId,
      contactIds: contacts.map(c => c.conversationId),
    });
    return true;
  } catch (acceptError) {
    toast(`Couldn't accept (${acceptError.code ?? acceptError.message}).`);
    return false;
  }
}

function answerSafety(send) {
  safetyAnswer?.(send);
  safetyAnswer = null;
}
$('safety-send').addEventListener('click', () => answerSafety(true));
$('safety-cancel').addEventListener('click', () => answerSafety(false));
$('safety').addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    e.stopPropagation();
    answerSafety(false);
  }
});

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = el('textarea');
    area.value = text;
    document.body.append(area);
    area.select();
    document.execCommand('copy');
    area.remove();
  }
  toast('Copied');
}

function openMoreMenu(m, anchor) {
  closePopovers();
  const menu = $('more-menu');
  const items = [];
  const add = (iconName, label, action) => {
    const item = el('button', 'menu-item');
    item.type = 'button';
    item.append(icon(iconName), el('span', '', label));
    item.addEventListener('click', ev => {
      ev.stopPropagation();
      closePopovers();
      action();
    });
    items.push(item);
  };
  if (m.kind === 'text' && m.body) {
    add('copy', 'Copy text', () => copyText(toUnicode(messagePieces(m))));
    if (canTranslate()) {
      add('note', translations.has(m.id) ? 'Show original' : 'Translate', () =>
        toggleTranslation(m)
      );
    }
  }
  if (canReplyTo(m)) {
    add('reply', 'Reply', () => startReply(m));
  }
  if (
    canReplyTo(m) &&
    m.direction !== 'outgoing' &&
    m.authorConversationId &&
    conversations.get(selectedId)?.type === 'group'
  ) {
    add('reply', 'Reply privately', () => replyPrivately(m));
  }
  if (
    canCreateChats() &&
    (m.kind === 'text' || m.body) &&
    conversations.get(selectedId)?.type === 'group'
  ) {
    add('forward', 'Start side chat', () => openSideChat(m));
  }
  if (canForward(m)) {
    add('forward', 'Forward', () => openForward(m));
  }
  add('check', 'Select', () => startSelect(m));
  if (m.poll && canSend()) {
    add('forward', 'Send this poll to…', () =>
      openPollForward(
        {
          question: m.poll.question,
          options: m.poll.options.map(option => option.text),
          allowMultiple: m.poll.allowMultiple,
        },
        []
      )
    );
  }
  if (m.poll?.canEnd && canSend()) {
    add('poll', 'End poll', () => endPoll(m));
  }
  if (m.canEdit) {
    add('edit', 'Edit', () => startEdit(m));
  }
  if (canReplyTo(m)) {
    const starred = starredIds.has(m.id);
    add('star', starred ? 'Unstar' : 'Star', () => setStar(m, !starred));
    add('clock', 'Remind me', () => openReminderMenu(m, anchor));
  }
  if (
    stickerFavoritesEnabled &&
    m.sticker?.packId != null &&
    m.sticker.stickerId != null
  ) {
    const fav = stickerFavorites.has(
      `${m.sticker.packId}:${m.sticker.stickerId}`
    );
    add(
      'star',
      fav ? 'Remove sticker from favorites' : 'Add sticker to favorites',
      () => setStickerFavorite(m.sticker.packId, m.sticker.stickerId, !fav)
    );
  }
  if (m.kind === 'text' && m.body && m.attachments.length > 0) {
    add('trash', 'Delete attachments, keep text', () =>
      deleteAttachmentsOnly(m)
    );
  }
  add('info', 'Info', () => openMessageInfo(m));
  add('trash', 'Delete for me', () => deleteMessage(m, false));
  if (m.canDeleteForEveryone) {
    add('trash', 'Delete for everyone', () => deleteMessage(m, true));
  }
  if (items.length === 0) {
    items.push(el('span', 'menu-empty', 'Nothing to do here'));
  }
  menu.replaceChildren(...items);
  placePopover(menu, anchor);
}

// Beyond Signal (decision F23): open the direct chat with the sender and
// quote their group message there.
async function replyPrivately(m) {
  const groupId = selectedId;
  await openContact(m.authorConversationId);
  if (selectedId !== m.authorConversationId) {
    return;
  }
  startReply({ ...m, privateFrom: groupId });
}

function startReply(m) {
  replyTo = m;
  const quote = $('reply-quote');
  const name =
    m.direction === 'outgoing' ? 'You' : nameOf(m.authorConversationId);
  quote.replaceChildren(
    nameLine(
      name,
      m.direction === 'outgoing' ? null : m.author,
      'quote-author'
    ),
    el(
      'span',
      'quote-text',
      m.kind === 'text' && !m.body && m.attachments[0]
        ? quoteLabel(m.attachments[0])
        : summarize(m)
    )
  );
  quote.className = 'reply-quote';
  if (m.direction !== 'outgoing' && m.author?.nameColor) {
    quote.classList.add(`nc-${m.author.nameColor}`);
  }
  if (m.kind === 'text' && m.attachments[0]?.hasThumbnail) {
    addQuoteThumb(
      quote,
      `api/thumbnail?${attachmentParams(m, 0, {
        width: String(previewWidth(QUOTE_THUMB_PX)),
      })}`
    );
  }
  $('reply-bar').hidden = false;
  focusCompose();
}

function cancelReply() {
  const wasEditing = editing !== null;
  replyTo = null;
  editing = null;
  $('reply-bar').hidden = true;
  $('reply-bar').classList.remove('editing');
  if (wasEditing) {
    setCompose('');
  }
}

// Edit mode reuses the reply bar to show what is being edited.
function startEdit(m) {
  cancelReply();
  editing = m;
  const quote = $('reply-quote');
  quote.className = 'reply-quote';
  quote.replaceChildren(
    el('span', 'quote-author', 'Edit message'),
    el('span', 'quote-text', summarize(m))
  );
  $('reply-bar').classList.add('editing');
  $('reply-bar').hidden = false;
  setCompose(m.body ?? '', m.mentions ?? [], m.formatting ?? []);
  focusCompose({ end: true });
}

async function deleteMessage(m, forEveryone) {
  if (keptByStar(m)) {
    return;
  }
  const question = forEveryone
    ? 'Delete this message for everyone?'
    : 'Delete this message for you?';
  if (!window.confirm(question)) {
    return;
  }
  try {
    await api('api/delete', { messageId: m.id, forEveryone });
    if (!forEveryone && messages.delete(m.id)) {
      renderMessages();
    }
  } catch (error) {
    toast(`Not deleted (${error.code ?? error.message}).`);
  }
}

// --- reminders (decision F49) -----------------------------------------------

// As Backchannel Android: "Remind me" on a message. The helper keeps them
// and tells open pages when one is due.
function reminderChoices(now = new Date()) {
  const at = (days, hour) => {
    const d = new Date(now);
    d.setDate(d.getDate() + days);
    d.setHours(hour, 0, 0, 0);
    return d.getTime();
  };
  const choices = [
    ['In 1 hour', now.getTime() + 60 * 60 * 1000],
    ['In 3 hours', now.getTime() + 3 * 60 * 60 * 1000],
  ];
  // Hidden when it's less than half an hour away, or past.
  if (at(0, 20) - now.getTime() >= 30 * 60 * 1000) {
    choices.push(['Tonight, 8 PM', at(0, 20)]);
  }
  choices.push(['Tomorrow, 9 AM', at(1, 9)]);
  return choices;
}

function openReminderMenu(m, anchor) {
  const menu = $('more-menu');
  const items = reminderChoices().map(([label, at]) => {
    const item = el('button', 'menu-item');
    item.type = 'button';
    item.append(icon('clock'), el('span', '', label));
    item.addEventListener('click', ev => {
      ev.stopPropagation();
      closePopovers();
      addReminder(m, at);
    });
    return item;
  });
  const pick = el('form', 'reminder-pick');
  const input = el('input', 'setting-input');
  input.type = 'datetime-local';
  const local = new Date(Date.now() - new Date().getTimezoneOffset() * 60000);
  input.min = local.toISOString().slice(0, 16);
  input.setAttribute('aria-label', 'Pick a date and time');
  const set = el('button', 'setting-button small', 'Set');
  set.type = 'submit';
  pick.append(input, set);
  pick.addEventListener('click', ev => ev.stopPropagation());
  pick.addEventListener('submit', ev => {
    ev.preventDefault();
    const at = new Date(input.value).getTime();
    if (!Number.isFinite(at) || at <= Date.now()) {
      toast('Pick a time in the future.');
      return;
    }
    closePopovers();
    addReminder(m, at);
  });
  menu.replaceChildren(...items, pick);
  placePopover(menu, anchor);
  $('more-menu').hidden = false;
}

async function addReminder(m, at) {
  try {
    await api('api/reminder', {
      conversationId: m.conversationId,
      messageId: m.id,
      at,
      preview: summarize(m),
    });
    const when = new Intl.DateTimeFormat(
      undefined,
      hc({
        weekday: 'short',
        hour: 'numeric',
        minute: '2-digit',
      })
    ).format(at);
    toast(`I'll remind you ${when}.`);
  } catch (error) {
    toast(`Reminder not set (${error.code ?? error.message}).`);
  }
}

async function loadDueReminders() {
  try {
    const { reminders } = await api('api/reminders');
    reminders.filter(r => r.due).forEach(showReminder);
  } catch {
    // They wait in the helper.
  }
}

const shownReminders = new Set();

function showReminder(r) {
  if (shownReminders.has(r.id)) {
    return;
  }
  shownReminders.add(r.id);
  const c = conversations.get(r.conversationId);
  const title = `Reminder: ${c ? displayTitle(c) : 'a message'}`;
  const open = () => {
    window.focus();
    jumpToMessage({ conversationId: r.conversationId, id: r.messageId });
  };
  // Shown once: the helper forgets it now.
  api('api/reminder', { removeId: r.id }).catch(() => {});
  const content = signalSettings?.notificationContent ?? 'message';
  const body = content === 'message' ? r.preview : 'Open to see the message';
  if ('Notification' in window && Notification.permission === 'granted') {
    const n = new Notification(title, {
      body: body.length > 200 ? `${body.slice(0, 199)}…` : body,
      tag: `reminder-${r.id}`,
      icon: 'icon.svg',
    });
    n.addEventListener('click', open);
  }
  reminderBanner(title, body, open);
}

// In the page too, in case notifications are off or missed.
function reminderBanner(title, body, open) {
  const bar = el('div', 'reminder-bar');
  const text = el('button', 'reminder-text');
  text.type = 'button';
  text.append(el('strong', '', title), el('span', '', body));
  text.addEventListener('click', () => {
    bar.remove();
    open();
  });
  const close = el('button', 'icon-button');
  close.type = 'button';
  close.title = 'Dismiss';
  close.append(icon('close'));
  close.addEventListener('click', () => bar.remove());
  bar.append(icon('clock'), text, close);
  $('reminders').append(bar);
}

// --- translate (decision F51) -----------------------------------------------

// The browser's own on-device translation (Chrome's Translator and
// LanguageDetector APIs, with downloadable language packs). Nothing leaves
// the browser; where the browser has no such API the menu item is absent.
const translations = new Map();

function canTranslate() {
  return 'Translator' in self && 'LanguageDetector' in self;
}

function targetLanguage() {
  return (navigator.language || 'en').split('-')[0];
}

async function toggleTranslation(m) {
  if (translations.has(m.id)) {
    translations.delete(m.id);
    messageCache.delete(m.id);
    renderMessages();
    return;
  }
  try {
    const detector = await LanguageDetector.create();
    const [best] = await detector.detect(m.body);
    const source = best?.detectedLanguage;
    const target = targetLanguage();
    if (!source || source === 'und') {
      toast("Couldn't tell what language that is.");
      return;
    }
    if (source === target) {
      toast('That message is already in your language.');
      return;
    }
    const availability = await Translator.availability({
      sourceLanguage: source,
      targetLanguage: target,
    });
    if (availability === 'unavailable') {
      toast(`This browser can't translate ${source} to ${target}.`);
      return;
    }
    if (availability !== 'available') {
      toast('Downloading the language pack in your browser…');
    }
    const translator = await Translator.create({
      sourceLanguage: source,
      targetLanguage: target,
    });
    let from = source;
    try {
      from =
        new Intl.DisplayNames([navigator.language], { type: 'language' }).of(
          source
        ) ?? source;
    } catch {
      // The code, then.
    }
    translations.set(m.id, {
      text: await translator.translate(m.body),
      from,
    });
    messageCache.delete(m.id);
    renderMessages();
  } catch (error) {
    toast(`Not translated (${error.message}).`);
  }
}

// --- keyword alerts (decision F50) ------------------------------------------

let keywordAlerts = [];

async function loadKeywords() {
  try {
    keywordAlerts = (await api('api/keywords')).words;
  } catch {
    keywordAlerts = [];
  }
}

// Whole words, any case, as on Android.
function matchesKeyword(text) {
  if (!text || keywordAlerts.length === 0) {
    return false;
  }
  return keywordAlerts.some(word => {
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(
      `(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`,
      'iu'
    ).test(text);
  });
}

function keywordsInput() {
  const input = el('input', 'setting-input');
  input.type = 'text';
  input.placeholder = 'Words, separated by commas';
  input.value = keywordAlerts.join(', ');
  input.addEventListener('change', async () => {
    try {
      const { words } = await api('api/keywords', {
        words: input.value.split(','),
      });
      keywordAlerts = words;
      input.value = words.join(', ');
      toast(words.length ? 'Keyword alerts saved.' : 'Keyword alerts off.');
    } catch (error) {
      toast(`Not saved (${error.code ?? error.message}).`);
    }
  });
  return input;
}

// --- notifications -----------------------------------------------------------

function notify(m) {
  const c = conversations.get(m.conversationId);
  if (!c || m.direction !== 'incoming' || isSilent(m)) {
    return;
  }
  // Keyword alerts (F50) get through a muted chat.
  if (c.muted && !matchesKeyword(m.body)) {
    return;
  }
  if (document.hasFocus() && selectedId === m.conversationId) {
    return;
  }
  if (!('Notification' in window) || Notification.permission === 'denied') {
    return;
  }
  // Signal's "Notification content" setting.
  const content = signalSettings?.notificationContent ?? 'message';
  if (content === 'off') {
    return;
  }
  const show = () => {
    const text = summarize(m);
    let title = displayTitle(c);
    let body =
      c.type === 'group' ? `${nameOf(m.authorConversationId)}: ${text}` : text;
    if (content === 'name') {
      body = 'New message';
    } else if (content === 'count') {
      title = 'Backchannel';
      body = 'New message';
    }
    if (signalSettings?.notificationSound) {
      new Audio('sounds/notification.ogg').play().catch(() => {});
    }
    const n = new Notification(title, {
      body: body.length > 200 ? `${body.slice(0, 199)}…` : body,
      tag: m.conversationId,
      icon:
        content !== 'count' && (customPhotoVersions[c.id] || c.avatarVersion)
          ? `api/avatar?${new URLSearchParams({ conversationId: c.id, v: customPhotoVersions[c.id] ? `custom-${customPhotoVersions[c.id]}` : c.avatarVersion })}`
          : 'icon.svg',
    });
    n.addEventListener('click', () => {
      window.focus();
      selectConversation(m.conversationId);
    });
  };
  if (Notification.permission === 'granted') {
    show();
  } else {
    Notification.requestPermission().then(p => {
      if (p === 'granted') {
        show();
      }
    });
  }
}

// --- live updates --------------------------------------------------------------

async function loadState() {
  const state = await api('api/state');
  bridgeState = state.state;
  capabilities = state.capabilities ?? [];
  loadSettings();
  preferredReactions = null;
  conversations.clear();
  rowCache.clear();
  for (const c of state.conversations) {
    conversations.set(c.id, c);
  }
  renderBanner();
  renderTitle();
  renderConversations();
  loadScheduled().catch(() => {});
  loadChatFolders().catch(() => {});
  if (selectedId && !conversations.has(selectedId)) {
    selectedId = null;
    cancelReply();
    $('empty').hidden = false;
    $('chat-head').hidden = true;
    $('messages').hidden = true;
    $('composer').hidden = true;
  } else if (selectedId && bridgeState === 'ready') {
    renderChatHeader();
    messages = new Map();
    clearExpiryTimers();
    await loadMessages();
  }
}

const HELPER_DOWN_AFTER_MS = 60_000;
const MAX_RECONNECT_DELAY_MS = 5_000;
let disconnectedSince = null;
let reconnectDelay = 1000;
let reconnectTimer = null;

function connectEvents() {
  const source = new EventSource('api/events');
  const on = (type, handler) =>
    source.addEventListener(type, e => handler(JSON.parse(e.data)));

  on('hello', () => {
    helperConnected = true;
    disconnectedSince = null;
    reconnectDelay = 1000;
    renderBanner();
    loadState()
      .then(loadDueReminders)
      .catch(() => {});
    // The helper may have restarted with transcripts switched on or off;
    // a tab opened before that would otherwise never show them.
    const wasEnabled = transcribeEnabled;
    loadTranscribe().then(() => {
      if (transcribeEnabled !== wasEnabled && selectedId) {
        renderMessages();
      }
    });
  });
  on('resync', () => loadState().catch(() => {}));
  on('scheduled.changed', ({ counts }) => {
    scheduledCounts = counts;
    renderScheduledButton();
    if (!$('scheduled').hidden) {
      loadScheduled().catch(() => {});
    }
  });
  on('state', ({ state }) => {
    bridgeState = state;
    if (state !== 'ready') {
      typingIn.clear();
      conversations.clear();
      renderConversations();
      renderTitle();
    }
    renderBanner();
  });
  on('customPhotos.changed', ({ versions }) => setCustomPhotos(versions));
  on('reminder.due', showReminder);
  on('keywords.changed', ({ words }) => {
    keywordAlerts = words;
  });
  on('autoReply.changed', value => {
    autoReplySettings = value;
  });
  on('transcript.ready', ({ messageId, index, text }) => {
    transcripts.set(`${messageId}:${index}`, { state: 'done', text });
    if (messages.has(messageId)) {
      renderMessages();
    }
  });
  on('autoSave.changed', value => {
    autoSaveSettings = value;
  });
  on('chatBackgrounds.changed', ({ versions }) => setChatBackgrounds(versions));
  on('groupBackgrounds.changed', all => {
    groupBackgrounds = all;
    applyGroupBackground();
  });
  on('viewPrefs.changed', prefs => {
    viewPrefs = prefs;
    if (selectedId) {
      renderMessages();
    }
  });
  on('conversation.updated', c => {
    conversations.set(c.id, c);
    renderConversations();
    renderTitle();
    if (c.id === selectedId) {
      renderChatHeader();
      maybeMarkRead();
    }
  });
  on('typing.changed', ({ conversationId, typists }) => {
    for (const t of typists) {
      if (t.author) {
        authors.set(t.authorConversationId, t.author);
      }
    }
    if (typists.length > 0) {
      typingIn.set(conversationId, typists);
    } else {
      typingIn.delete(conversationId);
    }
    renderConversations();
    if (conversationId === selectedId) {
      renderTyping();
    }
  });
  on('conversation.removed', ({ conversationId }) => {
    conversations.delete(conversationId);
    rowCache.delete(conversationId);
    renderConversations();
    renderTitle();
  });
  on('message.added', m => {
    rememberAuthors(m);
    // A new note leaves Note to Self unread (F52), as on Android: at once
    // when you're elsewhere, or when you leave it.
    const target = conversations.get(m.conversationId);
    if (
      target?.noteToSelf &&
      m.direction === 'outgoing' &&
      !m.body?.endsWith(CHAT_BACKGROUND_MARKER) &&
      Date.now() - m.sentAt < 60_000
    ) {
      if (selectedId === target.id) {
        noteToSelfPending = true;
      } else if (!isUnread(target)) {
        markNoteToSelfUnread(target.id);
      }
    }
    // After a jump, it arrives when paging reaches the newest.
    if (m.conversationId === selectedId && newerCursor === null) {
      putMessage(m);
      renderMessages();
      maybeMarkRead();
    }
    notify(m);
  });
  on('message.updated', m => {
    if (m.conversationId === selectedId && messages.has(m.id)) {
      putMessage(m);
      renderMessages();
    }
  });
  on('message.removed', ({ messageId }) => {
    if (messages.delete(messageId)) {
      renderMessages();
    }
  });
  source.addEventListener('error', () => {
    helperConnected = false;
    disconnectedSince ??= Date.now();
    renderBanner();
    // EventSource retries a dropped stream by itself, but gives up for good
    // when the reconnect gets an error status (a reverse proxy's 502 while
    // the helper restarts). Start over then, backing off up to 5 s.
    if (source.readyState === EventSource.CLOSED) {
      source.close();
      clearTimeout(reconnectTimer);
      const delay = reconnectDelay * (0.8 + Math.random() * 0.4);
      reconnectDelay = Math.min(reconnectDelay * 2, MAX_RECONNECT_DELAY_MS);
      reconnectTimer = setTimeout(connectEvents, delay);
    }
  });
}

// --- composer ------------------------------------------------------------------

// What the message box and the tray hold, ready to send; null if nothing.
function prepareCompose() {
  const {
    body: rawBody,
    mentions: rawMentions,
    formatting: rawFormatting,
  } = composeForSend();
  const conversationId = selectedId;
  const files = editing ? [] : draftsFor(conversationId);
  if (!conversationId || (rawBody.trim() === '' && files.length === 0)) {
    return null;
  }
  // A caption is trimmed; mentions move with it.
  const lead =
    files.length > 0 ? rawBody.length - rawBody.trimStart().length : 0;
  const body = files.length > 0 ? rawBody.trim() : rawBody;
  const mentions = rawMentions
    .map(mention => ({ ...mention, start: mention.start - lead }))
    .filter(mention => mention.start >= 0 && mention.start < body.length);
  const formatting = rawFormatting.flatMap(range => {
    const start = Math.max(0, range.start - lead);
    const end = Math.min(body.length, range.start + range.length - lead);
    return end > start ? [{ ...range, start, length: end - start }] : [];
  });
  const withMentions = {
    ...(mentions.length > 0 ? { mentions } : {}),
    ...(formatting.length > 0 ? { formatting } : {}),
  };
  return { conversationId, body, files, withMentions };
}

async function sendCurrent({ silent = false } = {}) {
  const prepared = prepareCompose();
  if (!prepared) {
    return;
  }
  const { conversationId, files, withMentions } = prepared;
  const body = silent ? prepared.body + SILENT_MARKER : prepared.body;
  $('send').disabled = true;
  $('send-error').hidden = true;
  // As Signal: sending goes back to the newest messages.
  if (newerCursor !== null) {
    await showLatest();
  }
  try {
    if (editing) {
      await api('api/edit', { messageId: editing.id, body, ...withMentions });
      cancelReply();
      setCompose('');
      return;
    }
    const attachmentUploadIds = [];
    for (const [i, draft] of files.entries()) {
      $('send').textContent =
        files.length > 1 ? `${i + 1}/${files.length}` : '…';
      // oxlint-disable-next-line no-await-in-loop
      attachmentUploadIds.push(await uploadFile(draft.file));
    }
    const { message } = await api('api/send', {
      conversationId,
      body,
      ...withMentions,
      ...(replyTo ? { quoteMessageId: replyTo.id } : {}),
      ...(replyTo?.privateFrom
        ? { privateReplyFrom: replyTo.privateFrom }
        : {}),
      ...(attachmentUploadIds.length > 0 ? { attachmentUploadIds } : {}),
      ...(composePreview?.url && attachmentUploadIds.length === 0
        ? { linkPreviewUrl: composePreview.url }
        : {}),
    });
    resetLinkPreview();
    if (replyTo?.privateFrom) {
      addPrivateLink({
        groupConversationId: replyTo.privateFrom,
        groupMessageId: replyTo.id,
        dmConversationId: conversationId,
        replyMessageId: message.id,
      });
    }
    clearDrafts(conversationId);
    setCompose('');
    cancelReply();
    // Events can get here first with a newer status (Sent); keep that.
    if (!messages.has(message.id)) {
      putMessage(message);
    }
    renderMessages();
    $('messages').scrollTop = $('messages').scrollHeight;
  } catch (error) {
    if (await confirmSafetyNumbers(error, conversationId)) {
      // The text and attachments are still in the box; send them again.
      $('send').disabled = false;
      await sendCurrent();
      return;
    }
    showError(
      SEND_ERRORS[error.reason] ?? `Not sent (${error.code ?? error.message}).`
    );
  } finally {
    $('send').disabled = false;
    $('send').textContent = 'Send';
    focusCompose();
  }
}

// --- scheduled messages (decision F29) ------------------------------------------

// Signal Desktop can't schedule; the helper keeps scheduled messages and
// sends them through Signal when they come due. As Signal on Android: hold
// (or right-click) Send to schedule; a clock by Send lists the chat's.
let scheduledCounts = {};
let scheduledItems = [];
// { id } while a scheduled message is being moved to a new time.
let rescheduling = null;

const DAY_MS = 24 * 60 * 60 * 1000;

function formatScheduleTime(ms) {
  const d = new Date(ms);
  const time = d.toLocaleTimeString(
    [],
    hc({ hour: 'numeric', minute: '2-digit' })
  );
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const days = Math.floor((d - start) / DAY_MS);
  if (days === 0) {
    return `Today, ${time}`;
  }
  if (days === 1) {
    return `Tomorrow, ${time}`;
  }
  const date = d.toLocaleDateString([], {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(d.getFullYear() === start.getFullYear() ? {} : { year: 'numeric' }),
  });
  return `${date}, ${time}`;
}

// Signal Android's choices: this evening, tomorrow morning, next Monday.
function schedulePresets(now = new Date()) {
  const at = (days, hour) => {
    const d = new Date(now);
    d.setDate(d.getDate() + days);
    d.setHours(hour, 0, 0, 0);
    return d.getTime();
  };
  const presets = [];
  if (now.getHours() < 17) {
    presets.push(at(0, 18));
  } else if (now.getHours() < 20) {
    presets.push(at(0, 21));
  }
  presets.push(at(1, 8));
  const toMonday = (8 - now.getDay()) % 7 || 7;
  if (toMonday > 1) {
    presets.push(at(toMonday, 8));
  }
  return presets;
}

function localInputValue(ms) {
  const d = new Date(ms);
  const p = n => String(n).padStart(2, '0');
  return (
    `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` +
    `T${p(d.getHours())}:${p(d.getMinutes())}`
  );
}

// Decision F85: the forward dialog's "Schedule…" uses the same times.
let schedulingForward = false;

function openForwardSchedule() {
  if (!forwarding || forwarding.kind === 'poll' || forwardSelected.size === 0) {
    return;
  }
  schedulingForward = true;
  openSchedule(null, { forward: true });
}

async function scheduleForward(sendAt) {
  const conversationIds = [...forwardSelected];
  const edit = forwardEditPayload();
  const list =
    forwarding.kind === 'messages' ? forwarding.messages : [forwarding.message];
  for (const m of list) {
    // oxlint-disable-next-line no-await-in-loop
    await api('api/scheduleForward', {
      conversationIds,
      sendAt,
      messageId: m.id,
      preview: summarize(withoutMarkers(m)).slice(0, 300),
      ...(forwarding.kind === 'message' && edit ? { edit } : {}),
      ...(forwarding.combine ? { combine: forwarding.combine } : {}),
    });
  }
  closeForward();
  endSelect();
  toast(
    `Forward scheduled for ${formatScheduleTime(sendAt)} to ${conversationIds.length} chat${conversationIds.length === 1 ? '' : 's'}.`
  );
}

function openSchedule(item = null, { forward = false } = {}) {
  if (!forward) {
    schedulingForward = false;
  }
  if (!item && !forward) {
    if (editing) {
      return;
    }
    if (replyTo?.privateFrom) {
      toast("A private reply can't be scheduled.");
      return;
    }
    if (!prepareCompose()) {
      toast(
        'Write a message first, then hold Send to schedule it or send it silently.'
      );
      return;
    }
  }
  rescheduling = item ? { id: item.id } : null;
  $('schedule-title').textContent = item
    ? 'Reschedule message'
    : forward
      ? 'Schedule forward'
      : 'Schedule message';
  const silent = el(
    'button',
    'schedule-option',
    'Send now, silently (no alert for Backchannel users)'
  );
  silent.type = 'button';
  silent.title =
    "Backchannel won't notify the people who get it. Other Signal apps still do.";
  silent.addEventListener('click', () => {
    closeSchedule();
    sendCurrent({ silent: true });
  });
  $('schedule-options').replaceChildren(
    ...(item || forward ? [] : [silent]),
    ...schedulePresets().map(at => {
      const option = el('button', 'schedule-option', formatScheduleTime(at));
      option.type = 'button';
      option.addEventListener('click', () => pickScheduleTime(at));
      return option;
    })
  );
  const now = Date.now();
  const input = $('schedule-at');
  input.min = localInputValue(now);
  // An hour from now, on the quarter hour.
  const suggested =
    item?.sendAt > now
      ? item.sendAt
      : Math.ceil((now + 60 * 60 * 1000) / (15 * 60 * 1000)) * 15 * 60 * 1000;
  input.value = localInputValue(suggested);
  $('schedule-send').disabled = false;
  $('schedule').hidden = false;
  $('schedule-options').querySelector('button')?.focus();
}

function closeSchedule() {
  rescheduling = null;
  schedulingForward = false;
  $('schedule').hidden = true;
}

async function pickScheduleTime(sendAt) {
  if (!Number.isFinite(sendAt) || sendAt <= Date.now()) {
    toast('Pick a time in the future.');
    return;
  }
  for (const b of $('schedule').querySelectorAll('button')) {
    b.disabled = true;
  }
  try {
    if (rescheduling) {
      await api('api/scheduled/update', { id: rescheduling.id, sendAt });
      toast(`Rescheduled for ${formatScheduleTime(sendAt)}`);
    } else if (schedulingForward) {
      await scheduleForward(sendAt);
    } else {
      await scheduleCurrent(sendAt);
    }
    closeSchedule();
  } catch (error) {
    toast(`Not scheduled (${error.code ?? error.message}).`);
  } finally {
    for (const b of $('schedule').querySelectorAll('button')) {
      b.disabled = false;
    }
  }
}

async function saveScheduledFile(file) {
  const params = new URLSearchParams({
    contentType: file.type || 'application/octet-stream',
    ...(file.name ? { name: file.name } : {}),
  });
  const res = await fetch(`api/scheduleFile?${params}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: file,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = new Error(data.error?.message ?? `HTTP ${res.status}`);
    error.code = data.error?.code ?? `HTTP ${res.status}`;
    throw error;
  }
  return data;
}

async function scheduleCurrent(sendAt) {
  const prepared = prepareCompose();
  if (!prepared) {
    return;
  }
  const { conversationId, body, files, withMentions } = prepared;
  const saved = [];
  for (const draft of files) {
    // oxlint-disable-next-line no-await-in-loop
    saved.push(await saveScheduledFile(draft.file));
  }
  await api('api/schedule', {
    conversationId,
    sendAt,
    body,
    ...withMentions,
    ...(replyTo ? { quoteMessageId: replyTo.id } : {}),
    ...(composePreview?.url && saved.length === 0
      ? { linkPreviewUrl: composePreview.url }
      : {}),
    files: saved,
  });
  resetLinkPreview();
  clearDrafts(conversationId);
  setCompose('');
  cancelReply();
  toast(`Scheduled for ${formatScheduleTime(sendAt)}`);
}

function renderScheduledButton() {
  const count = (selectedId && scheduledCounts[selectedId]) || 0;
  const button = $('scheduled-open');
  button.hidden = count === 0;
  $('scheduled-count').textContent = count > 1 ? String(count) : '';
  const label =
    count === 1 ? '1 scheduled message' : `${count} scheduled messages`;
  button.title = label;
  button.setAttribute('aria-label', label);
}

async function loadScheduled() {
  const params = new URLSearchParams({ conversationId: selectedId ?? '' });
  const { items, counts } = await api(`api/scheduled?${params}`);
  scheduledCounts = counts;
  scheduledItems = selectedId ? items : [];
  renderScheduledButton();
  if (!$('scheduled').hidden) {
    renderScheduledList();
  }
}

// The text as it will read: mentions by name.
function scheduledText(item) {
  if (item.forward) {
    const text = item.forward.edit?.body ?? item.forward.preview ?? '';
    return `Forward: ${text.replaceAll(MENTION_PLACEHOLDER, '@').trim() || 'message'}`;
  }
  const at = new Map(item.mentions.map(m => [m.start, m.conversationId]));
  let text = '';
  for (let i = 0; i < item.body.length; i += 1) {
    text += at.has(i) ? `@${nameOf(at.get(i))}` : item.body[i];
  }
  return text.trim();
}

function renderScheduledList() {
  const list = $('scheduled-list');
  if (scheduledItems.length === 0) {
    closeScheduledList();
    return;
  }
  list.replaceChildren(
    ...scheduledItems.map(item => {
      const li = el('li', item.failed ? 'failed' : '');
      const when = el('div', 'scheduled-when', formatScheduleTime(item.sendAt));
      if (item.failed) {
        when.append(
          el('span', 'scheduled-failed', ` · Not sent (${item.failed})`)
        );
      }
      const files =
        item.files.length === 0
          ? ''
          : item.files.length === 1
            ? (item.files[0].fileName ?? '1 file')
            : `${item.files.length} files`;
      const text = scheduledText(item);
      li.append(
        when,
        el('div', 'scheduled-text', text || files),
        ...(text && files ? [el('div', 'scheduled-files sub', files)] : [])
      );
      const actions = el('div', 'scheduled-actions');
      const action = (label, onClick, className = 'secondary') => {
        const b = el('button', className, label);
        b.type = 'button';
        b.addEventListener('click', async () => {
          b.disabled = true;
          try {
            await onClick();
          } catch (error) {
            toast(`Failed (${error.code ?? error.message}).`);
          } finally {
            b.disabled = false;
          }
        });
        return b;
      };
      actions.append(
        action('Delete', () => api('api/scheduled/delete', { id: item.id })),
        action('Reschedule', () => openSchedule(item)),
        action(
          'Send now',
          () => api('api/scheduled/sendNow', { id: item.id }),
          ''
        )
      );
      li.append(actions);
      return li;
    })
  );
}

async function openScheduledList() {
  $('scheduled').hidden = false;
  try {
    await loadScheduled();
  } catch {
    // The list shows what it had.
  }
  renderScheduledList();
}

function closeScheduledList() {
  $('scheduled').hidden = true;
}

// --- message box: mentions and formatting ----------------------------------------

// The box is editable HTML so it can show styles and mentions as Signal's
// does. What it holds is read back as a list of characters, each with its
// styles and, for a mention, who it names; that list is what gets sent.
const MENTION_PLACEHOLDER = '￼';
const STYLES = ['bold', 'italic', 'strikethrough', 'monospace', 'spoiler'];
const STYLE_LABEL = {
  bold: 'Bold',
  italic: 'Italic',
  strikethrough: 'Strikethrough',
  monospace: 'Monospace',
  spoiler: 'Spoiler',
};
// Signal's own shortcuts (ts/quill/formatting/menu.dom.tsx).
const STYLE_SHORTCUT = {
  bold: 'Ctrl+B',
  italic: 'Ctrl+I',
  strikethrough: 'Ctrl+Shift+X',
  monospace: 'Ctrl+E',
  spoiler: 'Ctrl+Shift+B',
};
// The menu and the bar: Signal's styles, plus bold italic in one step (two
// ranges over the same text, as Signal itself sends it).
const FORMAT_OPTIONS = [
  { key: 'bold', styles: ['bold'] },
  { key: 'italic', styles: ['italic'] },
  { key: 'bolditalic', styles: ['bold', 'italic'], label: 'Bold Italic' },
  { key: 'strikethrough', styles: ['strikethrough'] },
  { key: 'monospace', styles: ['monospace'] },
  { key: 'spoiler', styles: ['spoiler'] },
].map(o => ({
  label: STYLE_LABEL[o.key],
  shortcut: STYLE_SHORTCUT[o.key] ?? '',
  ...o,
}));
const CLASS_STYLE = Object.fromEntries(
  Object.entries(STYLE_CLASS).map(([style, cls]) => [cls, style])
);
const TAG_STYLE = {
  B: 'bold',
  STRONG: 'bold',
  I: 'italic',
  EM: 'italic',
  S: 'strikethrough',
  STRIKE: 'strikethrough',
  DEL: 'strikethrough',
  CODE: 'monospace',
};
// The last selection in the box, as character offsets; the emoji picker
// takes the focus away and still inserts here.
let composeSelection = null;
// conversationId -> Promise of [{ conversationId, author }]
const memberCache = new Map();
let mentionQuery = null;
let mentionChoices = [];
let mentionIndex = 0;

// The forward dialog's box while that dialog is open (decision F32).
let composeTarget = null;

function composeBox() {
  return composeTarget ?? $('compose');
}

// [{ ch, styles: Set, mention?: { conversationId, title } }]
function readNodes(root, { dropPlaceholder }) {
  const chars = [];
  const leaves = [];
  const walk = (node, styles) => {
    if (node.nodeType === Node.TEXT_NODE) {
      for (const ch of node.data.replaceAll(MENTION_PLACEHOLDER, '')) {
        chars.push({ ch: ch === ' ' ? ' ' : ch, styles });
      }
      leaves.push(node);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) {
      return;
    }
    if (node.tagName === 'BR') {
      chars.push({ ch: '\n', styles });
      leaves.push(node);
      return;
    }
    if (node.dataset.cid) {
      chars.push({
        ch: MENTION_PLACEHOLDER,
        styles,
        mention: {
          conversationId: node.dataset.cid,
          title: node.dataset.title,
        },
      });
      leaves.push(node);
      return;
    }
    let inner = styles;
    const add = [
      TAG_STYLE[node.tagName],
      ...[...node.classList].map(cls => CLASS_STYLE[cls]),
    ].filter(Boolean);
    if (add.length > 0) {
      inner = new Set([...styles, ...add]);
    }
    const block = node !== root && /^(DIV|P|LI)$/.test(node.tagName);
    if (block && chars.length > 0 && chars.at(-1).ch !== '\n') {
      chars.push({ ch: '\n', styles: new Set() });
    }
    for (const child of node.childNodes) {
      walk(child, inner);
    }
  };
  walk(root, new Set());
  // A <br> at the very end only holds the caret on an empty last line.
  if (dropPlaceholder && leaves.at(-1)?.nodeName === 'BR') {
    chars.pop();
  }
  return chars;
}

function readCompose() {
  return readNodes(composeBox(), { dropPlaceholder: true });
}

// Where a DOM point falls, counted in characters.
function offsetAt(container, offset) {
  const box = composeBox();
  const range = document.createRange();
  range.setStart(box, 0);
  range.setEnd(container, offset);
  const holder = document.createElement('div');
  holder.append(range.cloneContents());
  return readNodes(holder, { dropPlaceholder: false }).length;
}

function selectionOffsets() {
  const box = composeBox();
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) {
    return null;
  }
  const range = sel.getRangeAt(0);
  if (
    !box.contains(range.startContainer) ||
    !box.contains(range.endContainer)
  ) {
    return null;
  }
  const a = offsetAt(range.startContainer, range.startOffset);
  const b = offsetAt(range.endContainer, range.endOffset);
  const length = readCompose().length;
  return { start: Math.min(a, length), end: Math.min(b, length) };
}

// The DOM point for a character offset, in a box this code drew.
function pointAt(target) {
  const box = composeBox();
  let at = 0;
  const leaves = [];
  const walk = node => {
    if (
      node.nodeType === Node.TEXT_NODE ||
      node.nodeName === 'BR' ||
      node.dataset?.cid
    ) {
      leaves.push(node);
      return;
    }
    for (const child of node.childNodes) {
      walk(child);
    }
  };
  walk(box);
  for (const leaf of leaves) {
    if (leaf.nodeType === Node.TEXT_NODE) {
      // Offsets here count characters; the DOM counts UTF-16 units.
      const cps = [...leaf.data];
      if (target <= at + cps.length) {
        return [leaf, cps.slice(0, target - at).join('').length];
      }
      at += cps.length;
    } else {
      if (target <= at) {
        return [leaf.parentNode, [...leaf.parentNode.childNodes].indexOf(leaf)];
      }
      at += 1;
    }
  }
  return [box, box.childNodes.length];
}

function selectOffsets(start, end = start) {
  const sel = window.getSelection();
  const range = document.createRange();
  range.setStart(...pointAt(start));
  range.setEnd(...pointAt(end));
  sel.removeAllRanges();
  sel.addRange(range);
  composeSelection = { start, end };
}

function styleKey(styles) {
  return STYLES.filter(s => styles.has(s)).join(' ');
}

// Draws the characters back into the box: one span per run of styles.
function drawCompose(chars) {
  const box = composeBox();
  const nodes = [];
  let run = null;
  let runKey = null;
  const holder = styles => {
    const key = styleKey(styles);
    if (key === '') {
      run = null;
      runKey = null;
      return null;
    }
    if (run && runKey === key) {
      return run;
    }
    run = el(
      'span',
      STYLES.filter(s => styles.has(s))
        .map(s => STYLE_CLASS[s])
        .join(' ')
    );
    runKey = key;
    nodes.push(run);
    return run;
  };
  const put = (parent, node) => {
    if (parent) {
      parent.append(node);
    } else {
      nodes.push(node);
    }
  };
  let text = '';
  let textStyles = null;
  const flush = () => {
    if (text) {
      put(holder(textStyles), document.createTextNode(text));
      text = '';
    }
  };
  for (const c of chars) {
    if (c.mention) {
      flush();
      const pill = el('span', 'mention', `@${c.mention.title ?? 'Someone'}`);
      pill.contentEditable = 'false';
      pill.dataset.cid = c.mention.conversationId;
      pill.dataset.title = c.mention.title ?? 'Someone';
      put(holder(c.styles), pill);
    } else if (c.ch === '\n') {
      flush();
      run = null;
      runKey = null;
      nodes.push(el('br'));
    } else {
      if (textStyles && styleKey(textStyles) !== styleKey(c.styles)) {
        flush();
      }
      textStyles = c.styles;
      text += c.ch;
    }
  }
  flush();
  if (chars.at(-1)?.ch === '\n') {
    nodes.push(el('br'));
  }
  box.replaceChildren(...nodes);
}

function charsOf(text, styles = new Set()) {
  return [
    ...text.replaceAll(MENTION_PLACEHOLDER, '').replace(/\r\n?/g, '\n'),
  ].map(ch => ({ ch, styles }));
}

// Messages hold U+FFFC where a mention is, plus ranges for styles.
function setCompose(text, mentions = [], formatting = []) {
  const byStart = new Map(mentions.map(m => [m.start, m]));
  const chars = [];
  let i = 0;
  for (const ch of text) {
    const styles = new Set(
      formatting
        .filter(r => r.start <= i && i < r.start + r.length)
        .map(r => r.style)
        .filter(s => STYLES.includes(s))
    );
    const mention = byStart.get(i);
    if (ch === MENTION_PLACEHOLDER && mention?.conversationId) {
      chars.push({
        ch,
        styles,
        mention: {
          conversationId: mention.conversationId,
          title: mention.title ?? 'Someone',
        },
      });
    } else if (ch === MENTION_PLACEHOLDER) {
      // A mention of someone the page can't name again: keep the words.
      chars.push(...charsOf(`@${mention?.title ?? 'Someone'}`, styles));
    } else {
      chars.push({ ch, styles });
    }
    i += ch.length;
  }
  drawCompose(chars);
  composeSelection = null;
  scheduleLinkPreview();
}

// Replaces start..end with the given characters, then puts the caret after.
function spliceCompose(start, end, inserted) {
  const chars = readCompose();
  chars.splice(start, end - start, ...inserted);
  drawCompose(chars);
  composeBox().focus();
  selectOffsets(start + inserted.length);
}

function insertPlain(text) {
  const at = selectionOffsets() ?? composeSelection;
  const length = readCompose().length;
  const start = at?.start ?? length;
  const end = at?.end ?? length;
  // Unicode-styled text comes in as Signal's styles (decision F33), and
  // markdown marks in it apply at once.
  const inserted = charsFromUnicode(text);
  if (inserted.length > 1) {
    const chars = readCompose();
    chars.splice(start, end - start, ...inserted);
    const done = fullMarkdownPass(chars, start, start + inserted.length);
    drawCompose(done);
    composeBox().focus();
    selectOffsets(start + inserted.length - (chars.length - done.length));
  } else {
    spliceCompose(start, end, inserted);
  }
  onComposeInput();
}

// The body as Signal wants it: U+FFFC for each mention, and style ranges.
function composeForSend() {
  // Marks still in the text apply now (decisions F33, F42).
  const chars = fullMarkdownPass(readCompose());
  // Ranges count UTF-16 units, as Signal's do.
  let body = '';
  const mentions = [];
  const formatting = [];
  const open = new Map();
  const units = [];
  for (const c of chars) {
    if (c.mention) {
      mentions.push({
        start: body.length,
        conversationId: c.mention.conversationId,
      });
    }
    units.push({ start: body.length, styles: c.styles });
    body += c.ch;
  }
  units.push({ start: body.length, styles: new Set() });
  for (const unit of units) {
    for (const style of STYLES) {
      if (unit.styles.has(style) && !open.has(style)) {
        open.set(style, unit.start);
      } else if (!unit.styles.has(style) && open.has(style)) {
        const start = open.get(style);
        formatting.push({ start, length: unit.start - start, style });
        open.delete(style);
      }
    }
  }
  return { body, mentions, formatting };
}

// Bold and the rest (or several at once): on for the whole selection
// unless all of it has them.
function toggleStyle(style) {
  const wanted = [style].flat();
  const at = selectionOffsets();
  if (!at || at.start === at.end) {
    return;
  }
  const chars = readCompose();
  const on = !selectionHas(wanted);
  for (let i = at.start; i < at.end; i += 1) {
    const styles = new Set(chars[i].styles);
    for (const one of wanted) {
      if (on) {
        styles.add(one);
      } else {
        styles.delete(one);
      }
    }
    chars[i] = { ...chars[i], styles };
  }
  drawCompose(chars);
  composeBox().focus();
  selectOffsets(at.start, at.end);
  updateFormatBar();
}

function selectionHas(style) {
  const wanted = [style].flat();
  const at = selectionOffsets();
  if (!at || at.start === at.end) {
    return false;
  }
  return readCompose()
    .slice(at.start, at.end)
    .every(c => wanted.every(one => c.styles.has(one)));
}

// Mentions name members of one chat; elsewhere they become plain words.
function dropComposeMentions() {
  const chars = readCompose();
  if (!chars.some(c => c.mention)) {
    return;
  }
  drawCompose(
    chars.flatMap(c =>
      c.mention ? charsOf(`@${c.mention.title}`, c.styles) : [c]
    )
  );
}

function focusCompose({ end = false } = {}) {
  const box = composeBox();
  box.focus();
  if (end || !selectionOffsets()) {
    selectOffsets(readCompose().length);
  }
}

// Keeps the empty box truly empty, so the placeholder shows.
// Signal's typing dots.
function typingDots() {
  const dots = el('span', 'typing-dots');
  dots.setAttribute('role', 'img');
  dots.setAttribute('aria-label', 'Typing');
  dots.append(el('span'), el('span'), el('span'));
  return dots;
}

// As Signal's timeline: a bubble with the dots under the last message, with
// the typists' photos in groups.
function renderTyping() {
  const box = $('typing');
  const typists = typingIn.get(selectedId) ?? [];
  if (typists.length === 0) {
    box.hidden = true;
    box.replaceChildren();
    return;
  }
  const messagesBox = $('messages');
  const atBottom =
    messagesBox.scrollHeight -
      messagesBox.scrollTop -
      messagesBox.clientHeight <
    80;
  const conversation = conversations.get(selectedId);
  const row = el('div', 'typing-row');
  if (conversation?.type === 'group') {
    const faces = el('span', 'typing-avatars');
    for (const t of typists.slice(0, 3)) {
      faces.append(
        avatar(
          t.authorConversationId,
          t.author ?? authorOf(t.authorConversationId) ?? { title: '' },
          28
        )
      );
    }
    row.append(faces);
  }
  const bubble = el('span', 'bubble typing-bubble');
  bubble.append(typingDots());
  row.append(bubble);
  const names = typists
    .map(t => (t.author ?? authorOf(t.authorConversationId))?.title)
    .filter(Boolean);
  row.title = names.length ? `${names.join(', ')} typing` : 'Typing';
  box.replaceChildren(row);
  box.hidden = false;
  if (atBottom) {
    messagesBox.scrollTop = messagesBox.scrollHeight;
  }
}

// Tells Signal we're typing, at most once a second; Signal itself refreshes,
// pauses after three seconds and honors the typing indicators setting.
let typingSentAt = 0;
let typingFor = null;

function sendTyping(typing) {
  if (!capabilities.includes('typing.send') || !selectedId) {
    return;
  }
  const now = Date.now();
  if (typing) {
    if (typingFor === selectedId && now - typingSentAt < 1000) {
      return;
    }
    typingSentAt = now;
    typingFor = selectedId;
  } else {
    if (typingFor !== selectedId) {
      return;
    }
    typingFor = null;
  }
  api('api/typing', { conversationId: selectedId, typing }).catch(() => {});
}

function onComposeInput() {
  if (composeTarget) {
    onForwardInput();
    return;
  }
  const box = composeBox();
  if (box.childNodes.length > 0 && readCompose().length === 0) {
    box.replaceChildren();
  }
  sendTyping(box.childNodes.length > 0);
  updateMentionPicker();
  updateFormatBar();
  scheduleLinkPreview();
}

// --- link previews in the composer (Signal fetches them) ---------------------

// { url, title, description, domain, image } once Signal has one for the
// draft's first link; `loading` while it fetches.
let composePreview = null;
// Links whose preview the user removed, until the message is sent.
let dismissedPreviews = new Set();
let previewTimer = null;
let previewSeq = 0;
const URL_HINT = /https?:\/\/\S/i;

function scheduleLinkPreview() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(updateLinkPreview, 300);
}

function resetLinkPreview() {
  clearTimeout(previewTimer);
  previewSeq += 1;
  composePreview = null;
  dismissedPreviews = new Set();
  renderLinkPreviewBar();
}

async function updateLinkPreview() {
  // The forward dialog's box isn't the message box (decision F32).
  if (composeTarget) {
    return;
  }
  const seq = ++previewSeq;
  const text = composeForSend().body;
  // As Signal: no link preview with attachments, or while editing.
  if (
    !selectedId ||
    editing ||
    draftsFor(selectedId).length > 0 ||
    !URL_HINT.test(text)
  ) {
    composePreview = null;
    renderLinkPreviewBar();
    return;
  }
  if (composePreview && text.includes(composePreview.url)) {
    return;
  }
  composePreview = { loading: true };
  renderLinkPreviewBar();
  let preview = null;
  try {
    ({ preview } = await api('api/linkPreview', {
      text,
      exclude: [...dismissedPreviews],
    }));
  } catch {
    preview = null;
  }
  if (seq !== previewSeq) {
    return;
  }
  composePreview = preview;
  renderLinkPreviewBar();
}

let previewImageUrl = null;

function renderLinkPreviewBar() {
  const bar = $('compose-preview');
  const card = $('compose-preview-card');
  if (previewImageUrl) {
    URL.revokeObjectURL(previewImageUrl);
    previewImageUrl = null;
  }
  bar.hidden = !composePreview;
  if (!composePreview) {
    card.replaceChildren();
    return;
  }
  if (composePreview.loading) {
    card.replaceChildren(
      el('span', 'compose-preview-loading', 'Loading preview…')
    );
    return;
  }
  const p = composePreview;
  const parts = [];
  if (p.image) {
    const img = el('img', 'compose-preview-image');
    img.alt = '';
    // The page's CSP allows blob: images, not data: ones.
    const bytes = Uint8Array.from(atob(p.image.data), c => c.charCodeAt(0));
    previewImageUrl = URL.createObjectURL(
      new Blob([bytes], { type: p.image.contentType })
    );
    img.src = previewImageUrl;
    parts.push(img);
  }
  const text = el('span', 'link-preview-text');
  if (p.title) {
    text.append(el('span', 'link-preview-title', p.title));
  }
  if (p.description) {
    text.append(el('span', 'link-preview-description', p.description));
  }
  text.append(el('span', 'link-preview-domain', p.domain ?? p.url));
  parts.push(text);
  card.replaceChildren(...parts);
}

function dismissLinkPreview() {
  if (composePreview?.url) {
    dismissedPreviews.add(composePreview.url);
  }
  previewSeq += 1;
  composePreview = null;
  renderLinkPreviewBar();
  // Signal then offers the next link in the message, if there is one.
  scheduleLinkPreview();
  focusCompose();
}

// --- voice notes (Signal's recorder) ------------------------------------------

// Signal stops a recording at one hour.
const MAX_RECORDING_MS = 60 * 60_000;
const MAX_PEAK_BARS = 120;
let encoderContext = null;
// { conversationId, stream, source, worklet, chunks, startedAt, peaks,
//   timer, done } while recording; then { conversationId, blob, url,
//   durationSeconds, waveform } as a draft waiting to be sent.
let recording = null;
let voiceDraft = null;

function formatDuration(seconds) {
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = n => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

async function getEncoderContext() {
  if (!encoderContext) {
    const context = new AudioContext();
    encoderContext = context.audioWorklet
      .addModule('mp3Encoder.js')
      .then(() => context)
      .catch(error => {
        encoderContext = null;
        context.close().catch(() => {});
        throw error;
      });
  }
  return encoderContext;
}

function showRecorder(mode) {
  const on = mode !== null;
  $('composer').classList.toggle('recording', on);
  $('recorder').hidden = !on;
  $('recorder').dataset.mode = mode ?? '';
  $('record-dot').hidden = mode !== 'recording';
  $('record-peaks').hidden = mode !== 'recording';
  $('record-audio').hidden = mode !== 'draft';
  $('record-time').hidden = mode !== 'recording';
}

function renderPeaks() {
  const bars = recording.peaks
    .slice(-MAX_PEAK_BARS)
    .reverse()
    .map(peak => {
      const bar = el('b');
      bar.style.height = `${Math.max(8, (peak / 255) * 100)}%`;
      return bar;
    });
  $('record-peaks').replaceChildren(...bars);
}

async function startRecording() {
  if (recording || voiceDraft || !selectedId) {
    return;
  }
  if (!window.AudioWorkletNode || !navigator.mediaDevices?.getUserMedia) {
    toast("This browser can't record voice messages.");
    return;
  }
  const conversationId = selectedId;
  let context;
  try {
    context = await getEncoderContext();
  } catch {
    toast('Voice messages need the encoder from the Signal image.');
    return;
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: { ideal: 1 } },
    });
  } catch (error) {
    // Rambox shows no permission prompt, so say what refused it.
    const hint =
      error?.name === 'NotFoundError'
        ? 'No microphone found on this computer.'
        : error?.name === 'NotReadableError'
          ? 'The microphone is in use by another app or blocked by the system.'
          : error?.name === 'NotAllowedError'
            ? 'The microphone was refused. On Windows, check Settings > Privacy & security > Microphone, including "Let desktop apps access your microphone".'
            : `Couldn't open the microphone.`;
    toast(`${hint} (${error?.name ?? error})`);
    return;
  }
  if (conversationId !== selectedId) {
    stream.getTracks().forEach(track => track.stop());
    return;
  }
  await context.resume();
  // As Signal's AudioRecorder: the encoder sends MP3 chunks, then the final
  // frame and the header with the full duration.
  const worklet = new AudioWorkletNode(context, 'mp3-encoder', {
    numberOfInputs: 1,
    numberOfOutputs: 0,
  });
  const chunks = [];
  const { promise: done, resolve } = Promise.withResolvers();
  const state = {
    conversationId,
    stream,
    worklet,
    chunks,
    startedAt: Date.now(),
    peaks: [],
    timer: null,
    done,
  };
  worklet.port.onmessage = ({ data }) => {
    if (data.type === 'chunk') {
      chunks.push(data.chunk);
    } else if (data.type === 'peak') {
      state.peaks.push(data.peak);
      if (recording === state) {
        renderPeaks();
      }
    } else if (data.type === 'complete') {
      chunks.push(data.finalFrame);
      resolve(data);
    }
  };
  state.source = context.createMediaStreamSource(stream);
  state.source.connect(worklet);
  state.timer = setInterval(() => {
    const elapsed = Date.now() - state.startedAt;
    $('record-time').textContent = formatDuration(elapsed / 1000);
    if (elapsed >= MAX_RECORDING_MS) {
      // As Signal: stopped at the limit, kept for you to send or discard.
      toast('Voice message recording stopped at the maximum length.');
      stopRecording({ send: false });
    }
  }, 250);
  recording = state;
  sendTyping(false);
  $('record-time').textContent = '0:00';
  $('record-peaks').replaceChildren();
  showRecorder('recording');
}

// Ends the recording. Returns the voice note, or null if it was discarded.
async function finishRecording() {
  const state = recording;
  if (!state) {
    return null;
  }
  recording = null;
  clearInterval(state.timer);
  state.worklet.port.postMessage({ type: 'stop' });
  const result = await state.done;
  state.source.disconnect();
  state.stream.getTracks().forEach(track => track.stop());
  const total = state.chunks.reduce((n, c) => n + c.byteLength, 0);
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const chunk of state.chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  // The header with the full duration replaces the placeholder.
  bytes.set(result.lametagFrame);
  return {
    conversationId: state.conversationId,
    blob: new Blob([bytes], { type: 'audio/mpeg' }),
    durationSeconds: result.duration,
    waveform: result.waveform,
  };
}

async function stopRecording({ send }) {
  const note = await finishRecording();
  if (!note) {
    return;
  }
  if (send) {
    showRecorder(null);
    await sendVoiceNote(note);
    return;
  }
  // Kept as a draft, as Signal does when you switch away.
  voiceDraft = { ...note, url: URL.createObjectURL(note.blob) };
  $('record-audio').src = voiceDraft.url;
  showRecorder('draft');
}

// The draft shows only in its own chat.
function renderVoiceDraft() {
  if (recording) {
    return;
  }
  showRecorder(
    voiceDraft && voiceDraft.conversationId === selectedId ? 'draft' : null
  );
}

function discardVoiceDraft() {
  if (voiceDraft) {
    URL.revokeObjectURL(voiceDraft.url);
    voiceDraft = null;
    $('record-audio').removeAttribute('src');
  }
}

async function cancelRecording() {
  await finishRecording();
  discardVoiceDraft();
  showRecorder(null);
}

async function sendVoiceDraft() {
  const note = voiceDraft;
  if (!note) {
    return;
  }
  voiceDraft = null;
  showRecorder(null);
  await sendVoiceNote(note);
  URL.revokeObjectURL(note.url);
  $('record-audio').removeAttribute('src');
}

async function sendVoiceNote(note) {
  const quoteMessageId =
    replyTo && note.conversationId === selectedId ? replyTo.id : undefined;
  try {
    const params = new URLSearchParams({
      contentType: 'audio/mpeg',
      voiceNote: JSON.stringify({
        durationSeconds: note.durationSeconds,
        waveform: note.waveform,
      }),
    });
    const res = await fetch(`api/upload?${params}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: note.blob,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const error = new Error(data.error?.message ?? `HTTP ${res.status}`);
      error.code = data.error?.code;
      throw error;
    }
    await api('api/send', {
      conversationId: note.conversationId,
      body: '',
      attachmentUploadIds: [data.uploadId],
      ...(quoteMessageId ? { quoteMessageId } : {}),
    });
    if (quoteMessageId) {
      cancelReply();
    }
  } catch (error) {
    showError(
      `Couldn't send the voice message (${error.code ?? error.message}).`
    );
  }
}

// --- format bar and menu -------------------------------------------------------

function styleButton(option, onClick) {
  const b = el('button', `format-button fb-${option.key}`);
  b.type = 'button';
  b.title = option.shortcut
    ? `${option.label} (${option.shortcut})`
    : option.label;
  b.setAttribute('aria-label', option.label);
  b.append(
    el(
      'span',
      option.styles.map(style => STYLE_CLASS[style]).join(' '),
      option.styles.map(style => STYLE_LABEL[style][0]).join('')
    )
  );
  b.addEventListener('mousedown', e => {
    // Keep the selection in the box.
    e.preventDefault();
  });
  b.addEventListener('click', e => {
    e.stopPropagation();
    onClick();
  });
  return b;
}

// --- formatting toolbar over the message box (decision F66) -----------------

// Mike, 2026-11-24: buttons over the box, like a word processor. With text
// selected they style it; with none they set the style for what you type
// next. Lists use the markdown bullets and numbers (F42).
// { add: Set, remove: Set, at: caret offset } while a style waits.
let pendingStyles = null;

function stylesAtCaret(at) {
  const chars = readCompose();
  const before = chars[at - 1];
  const styles = new Set(before && before.ch !== '\n' ? before.styles : []);
  if (pendingStyles && pendingStyles.at === at) {
    for (const s of pendingStyles.add) {
      styles.add(s);
    }
    for (const s of pendingStyles.remove) {
      styles.delete(s);
    }
  }
  return styles;
}

function formatCommand(styles) {
  const at = selectionOffsets() ?? composeSelection;
  if (!at) {
    return;
  }
  if (at.start !== at.end) {
    toggleStyle(styles);
  } else {
    const current = stylesAtCaret(at.start);
    const on = !styles.every(s => current.has(s));
    const add = new Set(
      pendingStyles?.at === at.start ? pendingStyles.add : []
    );
    const remove = new Set(
      pendingStyles?.at === at.start ? pendingStyles.remove : []
    );
    for (const s of styles) {
      (on ? add : remove).add(s);
      (on ? remove : add).delete(s);
    }
    pendingStyles = { add, remove, at: at.start };
    composeBox().focus();
    selectOffsets(at.start);
  }
  renderFormatToolbar();
}

function applyPendingStyles(data) {
  const at = selectionOffsets();
  const typed = [...data].length;
  if (!pendingStyles || !at || at.start - typed !== pendingStyles.at) {
    pendingStyles = null;
    return;
  }
  const chars = readCompose();
  for (let i = at.start - typed; i < at.start; i += 1) {
    if (chars[i].mention) {
      continue;
    }
    const styles = new Set(chars[i].styles);
    for (const s of pendingStyles.add) {
      styles.add(s);
    }
    for (const s of pendingStyles.remove) {
      styles.delete(s);
    }
    chars[i] = { ...chars[i], styles };
  }
  drawCompose(chars);
  selectOffsets(at.start);
  pendingStyles.at = at.start;
}

const TOOLBAR_LIST_PREFIX = /^([\u2003]*)(?:[•◦▪] (?:[☐☑] )?|\d+[.)] )/u;

// Bullets or numbers on the selected lines, or off when all have them.
function toggleList(kind) {
  const at = selectionOffsets() ?? composeSelection;
  const chars = readCompose();
  const start = at?.start ?? chars.length;
  const end = at?.end ?? start;
  let first = start;
  while (first > 0 && chars[first - 1].ch !== '\n') {
    first -= 1;
  }
  const lines = [];
  let lineStart = first;
  for (let i = first; i <= chars.length; i += 1) {
    if (i === chars.length || chars[i].ch === '\n') {
      lines.push([lineStart, i]);
      lineStart = i + 1;
      if (i >= end) {
        break;
      }
    }
  }
  const marker = kind === 'bullet' ? /^[\u2003]*[•◦▪] / : /^[\u2003]*\d+[.)] /;
  const allHave = lines.every(([a, b]) =>
    marker.test(lineText(chars.slice(a, b)))
  );
  let shift = 0;
  let caretShift = 0;
  lines.forEach(([a, b], n) => {
    const from = a + shift;
    const text = lineText(chars.slice(from, b + shift));
    const old = TOOLBAR_LIST_PREFIX.exec(text);
    const oldLength = old ? [...old[0]].length - [...old[1]].length : 0;
    const indent = old ? [...old[1]].length : 0;
    const prefix = allHave
      ? []
      : charsOf(kind === 'bullet' ? `${BULLETS[0]} ` : `${n + 1}. `);
    chars.splice(from + indent, oldLength, ...prefix);
    const delta = prefix.length - oldLength;
    if (n === 0) {
      caretShift = delta;
    }
    shift += delta;
  });
  drawCompose(chars);
  composeBox().focus();
  selectOffsets(
    Math.max(first, start + caretShift),
    Math.max(first, end + shift)
  );
  (composeTarget ? onForwardInput : onComposeInput)();
}

const TOOLBAR_BUTTONS = [
  { key: 'bold', label: 'B', title: 'Bold (Ctrl+B)', styles: ['bold'] },
  { key: 'italic', label: 'I', title: 'Italic (Ctrl+I)', styles: ['italic'] },
  {
    key: 'strikethrough',
    label: 'S',
    title: 'Strikethrough (Ctrl+Shift+X)',
    styles: ['strikethrough'],
  },
  {
    key: 'monospace',
    label: '</>',
    title: 'Monospace (Ctrl+E)',
    styles: ['monospace'],
  },
  {
    key: 'spoiler',
    label: 'Spoiler',
    title: 'Spoiler (Ctrl+Shift+B)',
    styles: ['spoiler'],
  },
  {
    key: 'bullet',
    label: '•',
    title: 'Bullets (Ctrl+Shift+8)',
    list: 'bullet',
  },
  {
    key: 'number',
    label: '1.',
    title: 'Numbered list (Ctrl+Shift+7)',
    list: 'number',
  },
];

function renderFormatToolbar() {
  const bar = $('format-toolbar');
  if (bar.childElementCount === 0) {
    for (const b of TOOLBAR_BUTTONS) {
      const button = el('button', `tb-${b.key}`, b.label);
      button.type = 'button';
      button.title = b.title;
      button.setAttribute('aria-label', b.title);
      if (b.styles) {
        button.setAttribute('aria-pressed', 'false');
      }
      // Keep the box's selection.
      button.addEventListener('mousedown', ev => ev.preventDefault());
      button.addEventListener('click', () => {
        if (b.list) {
          toggleList(b.list);
        } else {
          formatCommand(b.styles);
        }
      });
      bar.append(button);
    }
  }
  if (composeTarget) {
    return;
  }
  const box = $('compose');
  const at = document.activeElement === box ? selectionOffsets() : null;
  for (const b of TOOLBAR_BUTTONS) {
    if (!b.styles) {
      continue;
    }
    const on = !at
      ? false
      : at.start === at.end
        ? b.styles.every(s => stylesAtCaret(at.start).has(s))
        : selectionHas(b.styles);
    const button = bar.querySelector(`.tb-${b.key}`);
    button.classList.toggle('active', on);
    button.setAttribute('aria-pressed', String(on));
  }
}

// When anything under the messages takes room (this bar showing after the
// chat scrolled down, a reply bar, a draft tray), the newest message stays
// in view if it was (Mike, 2026-11-25: the bar covered the last message).
let messagesAtBottom = true;
$('messages').addEventListener(
  'scroll',
  () => {
    const box = $('messages');
    messagesAtBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  },
  { passive: true }
);
function keepNewestInView() {
  const box = $('messages');
  if (messagesAtBottom && !box.hidden) {
    box.scrollTop = box.scrollHeight;
  }
}
const newestObserver = new ResizeObserver(keepNewestInView);
newestObserver.observe($('messages'));
// So does a message that grows after it's drawn (a transcript or link
// preview arriving).
newestObserver.observe($('message-list'));
// A picture or video that finishes loading grows the list too.
$('messages').addEventListener('load', keepNewestInView, true);
$('messages').addEventListener('loadedmetadata', keepNewestInView, true);

// The bar shows whenever the message box does.
new MutationObserver(() => {
  $('format-toolbar').hidden = $('composer').hidden;
  renderFormatToolbar();
}).observe($('composer'), { attributes: true, attributeFilter: ['hidden'] });

function updateFormatBar() {
  const bar = $('format-bar');
  const box = composeBox();
  const at = document.activeElement === box ? selectionOffsets() : null;
  // The message box has the fixed bar over it instead (F66).
  if (
    !composeTarget ||
    !at ||
    at.start === at.end ||
    !$('format-menu').hidden
  ) {
    bar.hidden = true;
    return;
  }
  if (bar.childElementCount === 0) {
    bar.append(
      ...FORMAT_OPTIONS.map(option =>
        styleButton(option, () => toggleStyle(option.styles))
      )
    );
  }
  for (const option of FORMAT_OPTIONS) {
    bar
      .querySelector(`.fb-${option.key}`)
      .classList.toggle('active', selectionHas(option.styles));
  }
  bar.hidden = false;
  const rect = window.getSelection().getRangeAt(0).getBoundingClientRect();
  const b = bar.getBoundingClientRect();
  const left = Math.min(
    Math.max(8, rect.left + rect.width / 2 - b.width / 2),
    window.innerWidth - b.width - 8
  );
  bar.style.left = `${left}px`;
  bar.style.top = `${Math.max(8, rect.top - b.height - 8)}px`;
}

async function pasteFromClipboard() {
  try {
    insertPlain(await navigator.clipboard.readText());
  } catch {
    toast('Press Ctrl+V to paste.');
  }
}

// Right-click on selected text: Signal's styles, plus cut, copy and paste.
// Shift+right-click still gives the browser's own menu.
function openFormatMenu(x, y) {
  closePopovers();
  const menu = $('format-menu');
  const item = (label, shortcut, action, checked = null) => {
    const b = el('button', 'menu-item');
    b.type = 'button';
    b.setAttribute('role', checked === null ? 'menuitem' : 'menuitemcheckbox');
    if (checked !== null) {
      b.setAttribute('aria-checked', String(checked));
    }
    b.append(
      el('span', 'format-check', checked ? '✓' : ''),
      el('span', 'format-label', label),
      el('span', 'format-shortcut', shortcut)
    );
    b.addEventListener('mousedown', e => e.preventDefault());
    b.addEventListener('click', e => {
      e.stopPropagation();
      closeFormatMenu();
      action();
    });
    return b;
  };
  menu.replaceChildren(
    item('Cut', 'Ctrl+X', () => document.execCommand('cut')),
    item('Copy', 'Ctrl+C', () => document.execCommand('copy')),
    item('Paste', 'Ctrl+V', () => pasteFromClipboard()),
    el('div', 'menu-separator'),
    ...FORMAT_OPTIONS.map(option =>
      item(
        option.label,
        option.shortcut,
        () => toggleStyle(option.styles),
        selectionHas(option.styles)
      )
    )
  );
  $('format-bar').hidden = true;
  menu.hidden = false;
  const m = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(x, window.innerWidth - m.width - 8)}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - m.height - 8))}px`;
}

function closeFormatMenu() {
  $('format-menu').hidden = true;
}

// --- @mentions -----------------------------------------------------------------

function loadMembers(conversationId) {
  if (!memberCache.has(conversationId)) {
    const params = new URLSearchParams({ conversationId });
    const request = api(`api/members?${params}`)
      .then(({ members }) => members)
      .catch(() => {
        memberCache.delete(conversationId);
        return [];
      });
    memberCache.set(conversationId, request);
  }
  return memberCache.get(conversationId);
}

function fold(text) {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();
}

// As Signal's list: a name matches when one of its words starts with what
// was typed after the @.
function matchesMention(member, query) {
  if (!query) {
    return true;
  }
  const q = fold(query);
  const title = fold(member.author.title);
  return title.startsWith(q) || title.split(/\s+/).some(w => w.startsWith(q));
}

// The "@query" right before the caret, if the caret is in one.
function mentionTrigger() {
  if (document.activeElement !== composeBox()) {
    return null;
  }
  const at = selectionOffsets();
  if (!at || at.start !== at.end) {
    return null;
  }
  const before = readCompose()
    .slice(0, at.start)
    .map(c => c.ch)
    .join('');
  const match = /(^|\s)@([^\s@￼]{0,40})$/u.exec(before);
  if (!match) {
    return null;
  }
  const length = [...match[2]].length;
  return { start: at.start - length - 1, end: at.start, query: match[2] };
}

// The groups whose members can be mentioned: the chat's, or in the forward
// dialog every group picked (decision F32).
function mentionGroups() {
  const ids = composeTarget ? [...forwardSelected] : [selectedId];
  return ids.filter(id => conversations.get(id)?.type === 'group');
}

async function updateMentionPicker() {
  const groups = mentionGroups();
  const trigger = groups.length > 0 ? mentionTrigger() : null;
  if (!trigger) {
    closeMentionPicker();
    return;
  }
  const lists = await Promise.all(groups.map(loadMembers));
  const now = mentionTrigger();
  if (
    mentionGroups().join() !== groups.join() ||
    !now ||
    now.query !== trigger.query
  ) {
    return;
  }
  const members = [
    ...new Map(lists.flat().map(m => [m.conversationId, m])).values(),
  ].sort((a, b) => a.author.title.localeCompare(b.author.title));
  mentionQuery = now;
  // Everyone who matches, as Signal lists them; the list scrolls.
  mentionChoices = members.filter(m => matchesMention(m, now.query));
  mentionIndex = 0;
  renderMentionPicker();
}

function renderMentionPicker() {
  const picker = $('mention-picker');
  if (mentionChoices.length === 0) {
    closeMentionPicker();
    return;
  }
  picker.replaceChildren(
    ...mentionChoices.map((member, i) => {
      const row = el(
        'div',
        `mention-row${i === mentionIndex ? ' active' : ''}`
      );
      row.setAttribute('role', 'option');
      row.append(
        avatar(member.conversationId, member.author, 28),
        el('span', 'mention-name', member.author.title)
      );
      row.addEventListener('mousedown', e => {
        // Keep the focus in the message box.
        e.preventDefault();
        pickMention(member);
      });
      return row;
    })
  );
  picker.hidden = false;
  const box = composeBox().getBoundingClientRect();
  picker.style.left = `${box.left}px`;
  picker.style.width = `${Math.min(box.width, 360)}px`;
  picker.style.top = `${Math.max(8, box.top - picker.offsetHeight - 6)}px`;
  picker.children[mentionIndex]?.scrollIntoView({ block: 'nearest' });
}

function closeMentionPicker() {
  mentionQuery = null;
  mentionChoices = [];
  $('mention-picker').hidden = true;
}

function pickMention(member) {
  const trigger = mentionQuery ?? mentionTrigger();
  if (!trigger) {
    return;
  }
  closeMentionPicker();
  spliceCompose(trigger.start, trigger.end, [
    {
      ch: MENTION_PLACEHOLDER,
      styles: new Set(),
      mention: {
        conversationId: member.conversationId,
        title: member.author.title,
      },
    },
    { ch: ' ', styles: new Set() },
  ]);
}

// --- styled text: markdown shortcuts and Unicode copies (decision F33) -----------

// Typing *bold*, _italic_, ~strikethrough~ or `monospace` applies Signal's
// own style as the closing mark goes in; nested marks combine, so _*both*_
// is bold italic. Backspace right after takes it back to the typed marks.
const MARKDOWN_STYLE = {
  '*': 'bold',
  _: 'italic',
  '~': 'strikethrough',
  '`': 'monospace',
};
const WORD_CHAR = /[\p{L}\p{N}]/u;
// What the last conversion replaced, so Backspace can restore it.
let markdownUndo = null;
// The caret just after a conversion: the next character typed there is
// plain, not a continuation of the styled text before it.
let markdownCaret = null;

function applyMarkdown() {
  const at = selectionOffsets();
  if (!at || at.start !== at.end) {
    return false;
  }
  const chars = readCompose();
  const close = at.start - 1;
  const mark = chars[close];
  const style = mark && !mark.mention && MARKDOWN_STYLE[mark.ch];
  if (!style) {
    return false;
  }
  let open = close - 1;
  while (open >= 0 && chars[open].ch !== '\n' && chars[open].ch !== mark.ch) {
    open -= 1;
  }
  if (open < 0 || chars[open].ch !== mark.ch || chars[open].mention) {
    return false;
  }
  const inner = chars.slice(open + 1, close);
  const before = chars[open - 1];
  if (
    inner.length === 0 ||
    /\s/.test(inner[0].ch) ||
    /\s/.test(inner.at(-1).ch) ||
    (before && !before.mention && WORD_CHAR.test(before.ch))
  ) {
    return false;
  }
  const styled = inner.map(c => ({
    ...c,
    styles: new Set([...c.styles, style]),
  }));
  const next = [...chars.slice(0, open), ...styled, ...chars.slice(close + 1)];
  drawCompose(next);
  const caret = close - 1;
  selectOffsets(caret);
  markdownUndo = { chars, caret, restore: at.start };
  markdownCaret = caret;
  return true;
}

// Marks already in text (pasted, or left at send): the same rules, over
// from..to. Pairs are applied innermost-out, so _*x*_ and *_x_* both work.
// Text inside a link or already monospace is left as it is.
function markdownPass(chars, from = 0, to = chars.length) {
  const out = [...chars];
  let end = to;
  const isMark = c => c && !c.mention && MARKDOWN_STYLE[c.ch];
  const inLink = i => {
    let a = i;
    while (a > 0 && !/\s/.test(out[a - 1].ch)) {
      a -= 1;
    }
    let b = i;
    while (b < out.length && !/\s/.test(out[b].ch)) {
      b += 1;
    }
    return /https?:\/\/|www\./i.test(
      out
        .slice(a, b)
        .map(c => c.ch)
        .join('')
    );
  };
  let i = from;
  while (i < end) {
    const mark = out[i];
    const before = out[i - 1];
    if (
      !isMark(mark) ||
      mark.styles.has('monospace') ||
      (before && !before.mention && WORD_CHAR.test(before.ch))
    ) {
      i += 1;
      continue;
    }
    let close = i + 1;
    while (close < end && out[close].ch !== '\n' && out[close].ch !== mark.ch) {
      close += 1;
    }
    const after = out[close + 1];
    const inner = out.slice(i + 1, close);
    if (
      close >= end ||
      out[close].ch !== mark.ch ||
      out[close].mention ||
      inner.length === 0 ||
      /\s/.test(inner[0].ch) ||
      /\s/.test(inner.at(-1).ch) ||
      (after && !after.mention && WORD_CHAR.test(after.ch)) ||
      inLink(i)
    ) {
      i += 1;
      continue;
    }
    const style = MARKDOWN_STYLE[mark.ch];
    out.splice(
      i,
      close - i + 1,
      ...inner.map(c => ({ ...c, styles: new Set([...c.styles, style]) }))
    );
    end -= 2;
    // Look again from just before: the text inside may hold another pair,
    // and **x** closes its outer pair around the inner one.
    i = Math.max(from, i - 1);
  }
  return out;
}

// Markdown's block marks (decision F42), turned into what every Signal app
// shows: Signal carries only bold, italic, strikethrough, monospace and
// spoiler ranges, so the rest becomes plain characters. The rules are
// Backchannel Android's (Markdown.kt blocks()): "* item" is a • bullet and
// indented ones nest (◦, then ▪), "* [ ] " and "* [x] " add ☐ and ☑; "- "
// stays a dash; "1. " keeps its number; "# Heading" is a bold line;
// "> quote" is ▍ and italic; ---, *** or ___ alone is a rule; text between
// ``` fences is monospace; **x** and __x__ are bold; [text](url) is
// "text (url)". Indents become em spaces, which no Signal app collapses.
const BULLETS = ['•', '◦', '▪'];
const EM_SPACE = '\u2003';

// A tab, two spaces or an em space is one level.
function indentLevel(ws) {
  let level = 0;
  let spaces = 0;
  for (const ch of ws) {
    if (ch === ' ') {
      spaces += 1;
    } else {
      level += 1;
    }
  }
  return level + Math.floor(spaces / 2);
}

function bulletPrefix(ws) {
  const level = indentLevel(ws);
  return `${EM_SPACE.repeat(level)}${BULLETS[level % BULLETS.length]} `;
}

function lineText(line) {
  return line.map(c => c.ch).join('');
}

function withStyle(chars, style) {
  return chars.map(c =>
    c.mention ? c : { ...c, styles: new Set([...c.styles, style]) }
  );
}

// [text](url) as "text (url)", or just the url when the text is the url.
function markdownLinks(line) {
  const out = [];
  let i = 0;
  while (i < line.length) {
    const c = line[i];
    if (c.ch === '[' && !c.mention && !c.styles.has('monospace')) {
      const close = line.findIndex(
        (d, j) => j > i && (d.ch === ']' || d.ch === '[')
      );
      if (
        close > i + 1 &&
        line[close].ch === ']' &&
        line[close + 1]?.ch === '('
      ) {
        const end = line.findIndex(
          (d, j) => j > close + 1 && (d.ch === ')' || /\s/.test(d.ch))
        );
        if (end > close + 2 && line[end].ch === ')') {
          const text = line.slice(i + 1, close);
          const url = line.slice(close + 2, end);
          if (lineText(text) === lineText(url)) {
            out.push(...url);
          } else {
            out.push(...text, ...charsOf(' ('), ...url, ...charsOf(')'));
          }
          i = end + 1;
          continue;
        }
      }
    }
    out.push(c);
    i += 1;
  }
  return out;
}

// **x** and __x__ as bold, before the single marks are read.
function doubleMarks(line) {
  const out = [...line];
  const isDouble = (i, mark) =>
    out[i]?.ch === mark &&
    out[i + 1]?.ch === mark &&
    !out[i].mention &&
    !out[i].styles.has('monospace');
  let i = 0;
  while (i < out.length - 1) {
    const mark = out[i].ch;
    if ((mark !== '*' && mark !== '_') || !isDouble(i, mark)) {
      i += 1;
      continue;
    }
    let close = i + 2;
    while (close < out.length - 1 && !isDouble(close, mark)) {
      close += 1;
    }
    const inner = out.slice(i + 2, close);
    if (
      close >= out.length - 1 ||
      inner.length === 0 ||
      /\s/.test(inner[0].ch) ||
      /\s/.test(inner.at(-1).ch)
    ) {
      i += 2;
      continue;
    }
    out.splice(i, close - i + 2, ...withStyle(inner, 'bold'));
    i += inner.length;
  }
  return out;
}

function inlineMarks(line) {
  return markdownLinks(doubleMarks(line));
}

function blockMarkdownLine(line) {
  const text = lineText(line);
  let m = /^([ \t\u2003]*)\* (?:\[([ xX])\] )?(?=\S)/.exec(text);
  if (m) {
    const box = m[2] === undefined ? '' : m[2] === ' ' ? '☐ ' : '☑ ';
    return [
      ...charsOf(`${bulletPrefix(m[1])}${box}`),
      ...inlineMarks(line.slice(m[0].length)),
    ];
  }
  m = /^([ \t\u2003]*)(\d+[.)] )(?=\S)/.exec(text);
  if (m) {
    return [
      ...charsOf(`${EM_SPACE.repeat(indentLevel(m[1]))}${m[2]}`),
      ...inlineMarks(line.slice(m[0].length)),
    ];
  }
  m = /^ *#{1,6} +(?=\S)/.exec(text);
  if (m) {
    return withStyle(inlineMarks(line.slice(m[0].length)), 'bold');
  }
  m = /^ *> ?(?=\S)/.exec(text);
  if (m && !/^ *>\S/.test(text)) {
    return [
      ...charsOf('▍ '),
      ...withStyle(inlineMarks(line.slice(m[0].length)), 'italic'),
    ];
  }
  if (/^ *(?:-{3,}|\*{3,}|_{3,}) *$/.test(text)) {
    return charsOf('──────────');
  }
  m = /^[ \t\u2003]+/.exec(text);
  if (m && m[0].length < text.length) {
    return [
      ...charsOf(EM_SPACE.repeat(indentLevel(m[0]))),
      ...inlineMarks(line.slice(m[0].length)),
    ];
  }
  return inlineMarks(line);
}

// Over the lines that from..to touches; returns the new characters.
function blockMarkdownPass(chars, from = 0, to = chars.length) {
  let start = from;
  while (start > 0 && chars[start - 1].ch !== '\n') {
    start -= 1;
  }
  let end = to;
  while (end < chars.length && chars[end].ch !== '\n') {
    end += 1;
  }
  const lines = [[]];
  for (const c of chars.slice(start, end)) {
    if (c.ch === '\n') {
      lines.push([]);
    } else {
      lines.at(-1).push(c);
    }
  }
  const out = [];
  let inCode = false;
  lines.forEach((line, n) => {
    const fence = /^ *```/.test(lineText(line));
    if (fence) {
      inCode = !inCode;
      return;
    }
    if (out.length > 0 || n > 0) {
      out.push({ ch: '\n', styles: new Set() });
    }
    out.push(
      ...(inCode ? withStyle(line, 'monospace') : blockMarkdownLine(line))
    );
  });
  // A fence on the first line leaves a leading break; drop it.
  if (
    lines.length > 0 &&
    /^ *```/.test(lineText(lines[0])) &&
    out[0]?.ch === '\n'
  ) {
    out.shift();
  }
  return [...chars.slice(0, start), ...out, ...chars.slice(end)];
}

// Both passes, block marks first so "* item" is a bullet, not an opening *.
function fullMarkdownPass(chars, from = 0, to = chars.length) {
  const blocked = blockMarkdownPass(chars, from, to);
  return markdownPass(blocked, from, to + (blocked.length - chars.length));
}

// Typing "* " at the start of a line makes a bullet at once.
function applyBulletShortcut() {
  const at = selectionOffsets();
  if (!at || at.start !== at.end) {
    return false;
  }
  const chars = readCompose();
  let start = at.start;
  while (start > 0 && chars[start - 1].ch !== '\n') {
    start -= 1;
  }
  const typed = lineText(chars.slice(start, at.start));
  const m = /^([ \t\u2003]*)\* $/.exec(typed);
  if (!m) {
    return false;
  }
  const prefix = charsOf(bulletPrefix(m[1]));
  chars.splice(start, at.start - start, ...prefix);
  drawCompose(chars);
  selectOffsets(start + prefix.length);
  return true;
}

// A new line in a list starts the next item (the same bullet, or the next
// number); on an empty item it ends the list instead.
function insertNewline() {
  const before = selectionOffsets();
  if (before && before.start === before.end) {
    const shrink = replaceEmoticon(before.start, EMOTICONS_AT_SPACE, false);
    if (shrink !== null) {
      selectOffsets(before.start - shrink);
    }
  }
  const at = selectionOffsets() ?? composeSelection;
  const chars = readCompose();
  const caret = at?.start ?? chars.length;
  let start = caret;
  while (start > 0 && chars[start - 1].ch !== '\n') {
    start -= 1;
  }
  const line = lineText(chars.slice(start, caret));
  const m = /^([\u2003]*)(?:([•◦▪] (?:[☐☑] )?)|(\d+)([.)]) )(.*)$/su.exec(line);
  if (!m || (at && at.start !== at.end)) {
    insertPlain('\n');
    return;
  }
  if (m[5].trim() === '' && caret === start + line.length) {
    spliceCompose(start, caret, []);
    onComposeInput();
    return;
  }
  const next = m[2]
    ? `${m[1]}${m[2].replace('☑', '☐')}`
    : `${m[1]}${Number(m[3]) + 1}${m[4]} `;
  spliceCompose(caret, caret, charsOf(`\n${next}`));
  onComposeInput();
}

// Typed emoticons as emoji, Backchannel Android's list (decision F43).
// These change the moment the last character goes in; the second list
// waits for a space or new line, so ":Pizza" stays as typed. Either counts
// only on its own: after a space, a new line or the start of the text.
const EMOTICONS_NOW = {
  ':)': '🙂',
  ':-)': '🙂',
  '=)': '🙂',
  ':(': '🙁',
  ':-(': '🙁',
  ';)': '😉',
  ';-)': '😉',
  ":'(": '😢',
  ':|': '😐',
  ':-|': '😐',
  '>:(': '😠',
  'O:)': '😇',
  ':-/': '😕',
  ':-*': '😘',
};
const EMOTICONS_AT_SPACE = {
  ':D': '😃',
  ':-D': '😃',
  ':P': '😛',
  ':p': '😛',
  ';P': '😜',
  ':O': '😮',
  ':o': '😮',
  XD: '😆',
  xD: '😆',
  '<3': '❤️',
  '</3': '💔',
  ':*': '😘',
};

// The emoticon from `table` that ends at `end`, standing on its own,
// replaced in the box. Returns how many characters it shortened the text
// by, or null when there was none.
function replaceEmoticon(end, table, undo) {
  const chars = readCompose();
  for (const [text, emoji] of Object.entries(table)) {
    const start = end - text.length;
    if (start < 0) {
      continue;
    }
    const piece = chars.slice(start, end);
    if (piece.some(c => c.mention) || lineText(piece) !== text) {
      continue;
    }
    const before = chars[start - 1];
    if (before && before.ch !== ' ' && before.ch !== '\n') {
      continue;
    }
    const original = [...chars];
    const replaced = charsOf(emoji);
    chars.splice(start, text.length, ...replaced);
    drawCompose(chars);
    if (undo) {
      // Backspace right after puts the characters back.
      markdownUndo = {
        chars: original,
        caret: start + replaced.length,
        restore: end,
      };
    }
    return text.length - replaced.length;
  }
  return null;
}

// After a character is typed: an instant emoticon ending at the caret, or
// a waiting one ending just before a typed space.
function applyEmoticon(typed) {
  const at = selectionOffsets();
  if (!at || at.start !== at.end) {
    return false;
  }
  const spaced = typed === ' ';
  const shrink = spaced
    ? replaceEmoticon(at.start - 1, EMOTICONS_AT_SPACE, false)
    : replaceEmoticon(at.start, EMOTICONS_NOW, true);
  if (shrink === null) {
    return false;
  }
  selectOffsets(at.start - shrink);
  return true;
}

function undoMarkdown() {
  const at = selectionOffsets();
  if (!markdownUndo || !at || at.start !== at.end) {
    return false;
  }
  if (at.start !== markdownUndo.caret) {
    markdownUndo = null;
    return false;
  }
  const { chars, restore } = markdownUndo;
  markdownUndo = null;
  markdownCaret = null;
  drawCompose(chars);
  selectOffsets(restore);
  return true;
}

// Unicode's mathematical letters: styled text that survives being pasted
// anywhere, an SMS included. Copies use the sans-serif set, which reads like
// the text around it; pastes also understand the serif set.
const UNICODE_SETS = [
  { styles: ['bold'], upper: 0x1d5d4, lower: 0x1d5ee, digit: 0x1d7ec },
  { styles: ['italic'], upper: 0x1d608, lower: 0x1d622 },
  { styles: ['bold', 'italic'], upper: 0x1d63c, lower: 0x1d656 },
  { styles: ['monospace'], upper: 0x1d670, lower: 0x1d68a, digit: 0x1d7f6 },
  { styles: [], upper: 0x1d5a0, lower: 0x1d5ba, digit: 0x1d7e2 },
  { styles: ['bold'], upper: 0x1d400, lower: 0x1d41a, digit: 0x1d7ce },
  { styles: ['italic'], upper: 0x1d434, lower: 0x1d44e },
  { styles: ['bold', 'italic'], upper: 0x1d468, lower: 0x1d482 },
];
const STRIKE_MARK = '̶';
// code point -> { ch, styles }
const FROM_UNICODE = new Map([[0x210e, { ch: 'h', styles: ['italic'] }]]);
// The first set listed wins where two share a letter.
const learn = (code, ch, styles) => {
  if (!FROM_UNICODE.has(code)) {
    FROM_UNICODE.set(code, { ch, styles });
  }
};
for (const set of UNICODE_SETS) {
  for (let i = 0; i < 26; i += 1) {
    learn(set.upper + i, String.fromCharCode(65 + i), set.styles);
    learn(set.lower + i, String.fromCharCode(97 + i), set.styles);
  }
  for (let i = 0; set.digit && i < 10; i += 1) {
    learn(set.digit + i, String(i), set.styles);
  }
}

function unicodeSet(styles) {
  if (styles.has('monospace')) {
    return UNICODE_SETS[3];
  }
  if (styles.has('bold') && styles.has('italic')) {
    return UNICODE_SETS[2];
  }
  if (styles.has('bold')) {
    return UNICODE_SETS[0];
  }
  if (styles.has('italic')) {
    return UNICODE_SETS[1];
  }
  return null;
}

// [{ text, styles: Set }] -> plain text with the styles written in.
function toUnicode(pieces) {
  let out = '';
  for (const { text, styles } of pieces) {
    const set = unicodeSet(styles);
    for (const ch of text) {
      let mapped = ch;
      if (set && /[A-Z]/.test(ch)) {
        mapped = String.fromCodePoint(set.upper + ch.charCodeAt(0) - 65);
      } else if (set && /[a-z]/.test(ch)) {
        mapped = String.fromCodePoint(set.lower + ch.charCodeAt(0) - 97);
      } else if (set && /[0-9]/.test(ch)) {
        // Bold italic uses bold digits; italic has none.
        const digit =
          set.digit ?? (styles.has('bold') ? UNICODE_SETS[0].digit : null);
        mapped = digit ? String.fromCodePoint(digit + Number(ch)) : ch;
      }
      out += mapped;
      if (styles.has('strikethrough') && ch !== '\n') {
        out += STRIKE_MARK;
      }
    }
  }
  return out;
}

// Pasted text: mathematical letters and struck characters become Signal's
// styles again.
function charsFromUnicode(text) {
  const chars = [];
  for (const c of charsOf(text)) {
    if (c.ch === STRIKE_MARK && chars.length > 0) {
      const last = chars.at(-1);
      last.styles = new Set([...last.styles, 'strikethrough']);
      continue;
    }
    const known = FROM_UNICODE.get(c.ch.codePointAt(0));
    chars.push(
      known
        ? { ch: known.ch, styles: new Set(known.styles) }
        : { ...c, styles: new Set() }
    );
  }
  return chars;
}

// A message as styled pieces, with mentions written out.
function messagePieces(m) {
  const text = m.body ?? '';
  const mentions = m.mentions ?? [];
  const formatting = m.formatting ?? [];
  const edges = new Set([0, text.length]);
  for (const r of [...mentions, ...formatting]) {
    edges.add(Math.max(0, Math.min(text.length, r.start)));
    edges.add(Math.max(0, Math.min(text.length, r.start + r.length)));
  }
  const points = [...edges].sort((a, b) => a - b);
  const pieces = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    const start = points[i];
    const end = points[i + 1];
    const styles = new Set(
      formatting
        .filter(r => r.start <= start && r.start + r.length >= end)
        .map(r => r.style)
    );
    const mention = mentions.find(
      r => r.start <= start && r.start + r.length >= end
    );
    if (mention) {
      if (start === mention.start) {
        pieces.push({ text: `@${mention.title ?? 'Someone'}`, styles });
      }
    } else {
      pieces.push({ text: text.slice(start, end), styles });
    }
  }
  return pieces;
}

function hasUnicodeStyle(pieces) {
  return pieces.some(
    p => p.text && (unicodeSet(p.styles) || p.styles.has('strikethrough'))
  );
}

// Selected text in one message: its pieces, styles read from the page.
function selectedMessagePieces(range) {
  const bodyOf = node =>
    (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement)?.closest(
      '.body'
    );
  const body = bodyOf(range.startContainer);
  if (!body || body !== bodyOf(range.endContainer)) {
    return null;
  }
  const pieces = [];
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!range.intersectsNode(node)) {
      continue;
    }
    const from = node === range.startContainer ? range.startOffset : 0;
    const to = node === range.endContainer ? range.endOffset : node.data.length;
    const styles = new Set();
    for (let p = node.parentElement; p && p !== body; p = p.parentElement) {
      for (const cls of p.classList) {
        if (CLASS_STYLE[cls] && CLASS_STYLE[cls] !== 'highlight') {
          styles.add(CLASS_STYLE[cls]);
        }
      }
    }
    pieces.push({ text: node.data.slice(from, to), styles });
  }
  return pieces;
}

// Selected text in the message box, as pieces.
function selectedComposePieces() {
  const at = selectionOffsets();
  if (!at || at.start === at.end) {
    return null;
  }
  return readCompose()
    .slice(at.start, at.end)
    .map(c => ({
      text: c.mention ? `@${c.mention.title ?? 'Someone'}` : c.ch,
      styles: c.styles,
    }));
}

function copyStyled(e, { cut = false } = {}) {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
    return;
  }
  const inCompose = composeBox().contains(sel.anchorNode);
  const pieces = inCompose
    ? selectedComposePieces()
    : selectedMessagePieces(sel.getRangeAt(0));
  if (!pieces || !hasUnicodeStyle(pieces)) {
    return;
  }
  e.preventDefault();
  e.clipboardData.setData('text/plain', toUnicode(pieces));
  if (cut && inCompose) {
    const at = selectionOffsets();
    spliceCompose(at.start, at.end, []);
    composeBox().dispatchEvent(new Event('input'));
  }
}
document.addEventListener('copy', e => copyStyled(e));
document.addEventListener('cut', e => copyStyled(e, { cut: true }));

// --- message box events ----------------------------------------------------------
// The message box, and the forward dialog's (decision F32), share all of
// this; composeBox() is whichever one is being edited.
function wireComposeBox(box, onInput) {
  // Plain-text editing keeps the browser from adding its own markup; the
  // styles here come only from this code.
  box.contentEditable = 'plaintext-only';
  if (box.contentEditable !== 'plaintext-only') {
    box.contentEditable = 'true';
  }
  box.addEventListener('input', e => {
    if (
      e.inputType === 'insertText' &&
      MARKDOWN_STYLE[e.data] &&
      !e.isComposing &&
      applyMarkdown()
    ) {
      return;
    }
    markdownUndo = null;
    markdownCaret = null;
    if (e.inputType === 'insertText' && e.data && !e.isComposing) {
      applyPendingStyles(e.data);
    } else if (e.inputType !== 'insertCompositionText') {
      pendingStyles = null;
    }
    if (e.inputType === 'insertText' && e.data && !e.isComposing) {
      if (!applyEmoticon(e.data) && e.data === ' ') {
        applyBulletShortcut();
      }
    }
  });
  box.addEventListener('input', onInput);
  box.addEventListener('blur', () => {
    closeMentionPicker();
    $('format-bar').hidden = true;
  });
  box.addEventListener('beforeinput', e => {
    // The browser's own bold and the like would bypass Signal's styles.
    if (e.inputType.startsWith('format')) {
      e.preventDefault();
      return;
    }
    // Typing right after a markdown conversion starts plain text.
    const at = selectionOffsets();
    if (
      e.inputType === 'insertText' &&
      e.data &&
      !e.isComposing &&
      markdownCaret !== null &&
      at?.start === markdownCaret &&
      at.end === markdownCaret
    ) {
      e.preventDefault();
      markdownUndo = null;
      markdownCaret = null;
      spliceCompose(at.start, at.end, charsOf(e.data));
      if (!MARKDOWN_STYLE[e.data] || !applyMarkdown()) {
        markdownUndo = null;
        markdownCaret = null;
      }
      onInput();
    }
  });
  box.addEventListener('contextmenu', e => {
    const at = selectionOffsets();
    if (e.shiftKey || !at || at.start === at.end) {
      return;
    }
    e.preventDefault();
    openFormatMenu(e.clientX, e.clientY);
  });
  box.addEventListener('drop', e => {
    if (e.dataTransfer?.files.length) {
      return;
    }
    // Dropped text comes in plain, where it was dropped.
    e.preventDefault();
    const text = e.dataTransfer?.getData('text/plain') ?? '';
    const point = document.caretRangeFromPoint?.(e.clientX, e.clientY);
    if (point && composeBox().contains(point.startContainer)) {
      const at = offsetAt(point.startContainer, point.startOffset);
      composeSelection = { start: at, end: at };
      window.getSelection().removeAllRanges();
    }
    insertPlain(text);
  });
  box.addEventListener(
    'keydown',
    e => {
      if (!$('mention-picker').hidden && mentionChoices.length > 0) {
        const move = { ArrowDown: 1, ArrowUp: -1 }[e.key];
        if (move) {
          mentionIndex =
            (mentionIndex + move + mentionChoices.length) %
            mentionChoices.length;
          renderMentionPicker();
        } else if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
          pickMention(mentionChoices[mentionIndex]);
        } else if (e.key === 'Escape') {
          closeMentionPicker();
        } else {
          return;
        }
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      if (e.key === 'Enter' && e.shiftKey && !e.isComposing) {
        e.preventDefault();
        e.stopImmediatePropagation();
        insertNewline();
        return;
      }
      if (e.key === 'Backspace' && !e.ctrlKey && !e.altKey && undoMarkdown()) {
        e.preventDefault();
        e.stopImmediatePropagation();
        onInput();
        return;
      }
      if (!(e.ctrlKey || e.metaKey) || e.altKey) {
        return;
      }
      const key = e.key.toLowerCase();
      const style = e.shiftKey
        ? { x: 'strikethrough', b: 'spoiler' }[key]
        : { b: 'bold', i: 'italic', e: 'monospace' }[key];
      // Lists (F66), as in Google Docs: Ctrl+Shift+8 bullets, +7 numbers.
      const list = e.shiftKey
        ? { 8: 'bullet', '*': 'bullet', 7: 'number', '&': 'number' }[
            e.code === 'Digit8' ? 8 : e.code === 'Digit7' ? 7 : key
          ]
        : null;
      if (style) {
        e.preventDefault();
        e.stopImmediatePropagation();
        formatCommand([style]);
      } else if (list) {
        e.preventDefault();
        e.stopImmediatePropagation();
        toggleList(list);
      } else if (key === 'u' && !e.shiftKey) {
        // Signal has no underline.
        e.preventDefault();
        toast('Signal has no underline.');
      }
    },
    { capture: true }
  );
}
wireComposeBox($('compose'), onComposeInput);
document.addEventListener('selectionchange', () => {
  const at = selectionOffsets();
  if (at) {
    composeSelection = at;
  }
  if (document.activeElement === composeBox()) {
    updateFormatBar();
    renderFormatToolbar();
    if (mentionQuery || !$('mention-picker').hidden) {
      updateMentionPicker();
    }
  }
});
document.addEventListener('mousedown', e => {
  if (!e.target.closest?.('#format-menu')) {
    closeFormatMenu();
  }
});

// --- attachments to send ------------------------------------------------------

// conversationId -> [{ file, url }], kept per chat as Signal does.
const drafts = new Map();
const MAX_DRAFTS = 32;

function draftsFor(conversationId) {
  return drafts.get(conversationId) ?? [];
}

function addDrafts(fileList) {
  if (!selectedId) {
    return;
  }
  const list = [...draftsFor(selectedId)];
  for (const file of fileList) {
    if (list.length >= MAX_DRAFTS) {
      toast(`Up to ${MAX_DRAFTS} attachments at a time.`);
      break;
    }
    const url =
      file.type.startsWith('image/') || file.isGif
        ? URL.createObjectURL(file)
        : null;
    list.push({ file, url });
  }
  drafts.set(selectedId, list);
  renderDrafts();
  focusCompose();
}

function removeDraft(conversationId, draft) {
  if (draft.url) {
    URL.revokeObjectURL(draft.url);
  }
  drafts.set(
    conversationId,
    draftsFor(conversationId).filter(d => d !== draft)
  );
  renderDrafts();
}

function clearDrafts(conversationId) {
  for (const draft of draftsFor(conversationId)) {
    if (draft.url) {
      URL.revokeObjectURL(draft.url);
    }
  }
  drafts.delete(conversationId);
  renderDrafts();
}

function renderDrafts() {
  const tray = $('draft-tray');
  const list = selectedId ? draftsFor(selectedId) : [];
  tray.hidden = list.length === 0;
  const conversationId = selectedId;
  tray.replaceChildren(
    ...list.map(draft => {
      const tile = el('span', 'draft');
      if (draft.url && draft.file.isGif) {
        const video = el('video', 'draft-gif');
        video.src = draft.url;
        video.muted = true;
        video.loop = true;
        video.autoplay = true;
        video.playsInline = true;
        tile.append(video);
      } else if (draft.url) {
        const img = el('img', 'draft-image');
        img.alt = '';
        img.src = draft.url;
        tile.append(img);
      } else {
        tile.classList.add('draft-file');
        tile.append(
          icon('file'),
          el('span', 'draft-name', draft.file.name || 'File'),
          el('span', 'draft-size', formatSize(draft.file.size))
        );
      }
      const remove = el('button', 'draft-remove');
      remove.type = 'button';
      remove.title = 'Remove attachment';
      remove.setAttribute('aria-label', 'Remove attachment');
      remove.append(icon('close'));
      remove.addEventListener('click', () =>
        removeDraft(conversationId, draft)
      );
      tile.append(remove);
      return tile;
    })
  );
  scheduleLinkPreview();
}

async function uploadFile(file) {
  const params = new URLSearchParams({
    contentType: file.type || 'application/octet-stream',
    ...(file.name ? { name: file.name } : {}),
    ...(file.isGif ? { gif: '1' } : {}),
  });
  const res = await fetch(`api/upload?${params}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: file,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 413) {
    // From a reverse proxy in front of the helper, not from Signal.
    const error = new Error('HTTP 413');
    error.reason = 'proxyTooLarge';
    throw error;
  }
  if (!res.ok) {
    const error = new Error(data.error?.message ?? `HTTP ${res.status}`);
    error.code = data.error?.code;
    error.reason = data.error?.reason;
    throw error;
  }
  return data.uploadId;
}

// Files from the clipboard: screenshots, copied images, copied files.
// Text comes in plain; styles are set here, as in Signal.
$('compose').addEventListener('paste', e => {
  const files = [...(e.clipboardData?.files ?? [])];
  e.preventDefault();
  if (files.length > 0) {
    if (!editing) {
      addDrafts(files);
    }
    return;
  }
  insertPlain(e.clipboardData?.getData('text/plain') ?? '');
});
$('settings-open').append(icon('settings'));
$('settings-open').addEventListener('click', openSettings);
$('chat-menu-open').append(icon('more'));
$('details-close').append(icon('close'));
$('details-close').addEventListener('click', closeDetails);
$('details').addEventListener('click', e => {
  if (e.target === $('details')) {
    closeDetails();
  }
});
// As Signal: the chat header opens the chat's details.
for (const id of ['chat-avatar', 'chat-title']) {
  $(id).addEventListener('click', () => {
    if (selectedId) {
      openDetails(selectedId);
    }
  });
}
$('chat-menu-open').addEventListener('click', ev => {
  ev.stopPropagation();
  if (selectedId) {
    openChatMenu(selectedId, $('chat-menu-open'));
  }
});
$('settings-close').append(icon('close'));
$('settings-close').addEventListener('click', closeSettings);
$('settings').addEventListener('click', e => {
  if (e.target === $('settings')) {
    closeSettings();
  }
});
applyTheme(pageTheme());
$('sticker-open').append(icon('sticker'));
$('sticker-open').addEventListener('click', ev => {
  ev.stopPropagation();
  if (!$('sticker-picker').hidden) {
    closePopovers();
    return;
  }
  openStickerPicker($('sticker-open'));
});
$('gif-open').addEventListener('click', ev => {
  ev.stopPropagation();
  if (!$('gif-picker').hidden) {
    closePopovers();
    return;
  }
  openGifPicker($('gif-open'), file => addDrafts([file]));
});
$('emoji-open').append(icon('react'));
$('emoji-open').addEventListener('click', ev => {
  ev.stopPropagation();
  if (!$('emoji-picker').hidden) {
    closePopovers();
    return;
  }
  openEmojiPicker($('emoji-open'), insertEmoji);
});
$('attach').append(icon('attach'));
$('attach').addEventListener('click', () => $('attach-input').click());
$('attach-input').addEventListener('change', () => {
  addDrafts([...$('attach-input').files]);
  $('attach-input').value = '';
});
$('chat').addEventListener('dragover', e => {
  if (selectedId && e.dataTransfer?.types.includes('Files')) {
    e.preventDefault();
    $('chat').classList.add('dropping');
  }
});
$('chat').addEventListener('dragleave', e => {
  if (e.target === $('chat') || !$('chat').contains(e.relatedTarget)) {
    $('chat').classList.remove('dropping');
  }
});
$('chat').addEventListener('drop', e => {
  $('chat').classList.remove('dropping');
  if (selectedId && e.dataTransfer?.files.length) {
    e.preventDefault();
    addDrafts([...e.dataTransfer.files]);
  }
});

// --- forward -----------------------------------------------------------------

// Unlike Signal: any number of chats, and every chat, most recent first.
let forwarding = null;
const forwardSelected = new Set();

function canForward(m) {
  return (
    (m.kind === 'text' || m.kind === 'sticker') &&
    (Boolean(m.body) || m.attachments.length > 0 || Boolean(m.sticker))
  );
}

// Contacts with no chat yet, for the end of the forward list (F66).
let forwardContacts = [];

async function loadForwardContacts() {
  try {
    const { contacts } = await api('api/contacts');
    forwardContacts = contacts.map(c => ({
      id: c.conversationId,
      title: c.title,
      avatarColor: c.avatarColor,
      avatarVersion: c.avatarVersion,
      noteToSelf: c.noteToSelf,
      type: 'direct',
    }));
  } catch {
    forwardContacts = [];
  }
  if (!$('forward').hidden) {
    renderForwardList();
  }
}

// Mike's order (2026-11-24, decision F66): pinned chats in pin order, then
// the open chats newest first, then groups not listed yet, then people not
// listed yet (both by name). Returns [[label, chats], ...].
function forwardSections() {
  const query = $('forward-search').value.trim().toLowerCase();
  const matches = c =>
    !c.blocked &&
    (!query ||
      displayTitle(c).toLowerCase().includes(query) ||
      (c.title ?? '').toLowerCase().includes(query));
  const all = [...conversations.values()].filter(matches);
  const listed = new Set();
  const take = list => {
    const out = list.filter(c => !listed.has(c.id));
    for (const c of out) {
      listed.add(c.id);
    }
    return out;
  };
  const byName = (a, b) =>
    displayTitle(a).localeCompare(displayTitle(b), undefined, {
      sensitivity: 'base',
    });
  const pinned = take(
    all
      .filter(c => c.pinned)
      .sort((a, b) => (a.pinnedIndex ?? 0) - (b.pinnedIndex ?? 0))
  );
  const recent = take(
    all
      .filter(c => !c.archived && c.lastActivityAt)
      .sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0))
  );
  const groups = take(all.filter(c => c.type === 'group').sort(byName));
  const people = take(
    [
      ...all.filter(c => c.type !== 'group'),
      ...forwardContacts.filter(c => !conversations.has(c.id) && matches(c)),
    ].sort(byName)
  );
  return [
    ['Pinned', pinned],
    ['Recent chats', recent],
    ['Groups', groups],
    ['Contacts', people],
  ].filter(([, list]) => list.length > 0);
}

function forwardRow(c) {
  const li = el('li');
  const box = el('input');
  box.type = 'checkbox';
  box.checked = forwardSelected.has(c.id);
  li.append(
    box,
    conversationAvatar(c, 36),
    el('span', 'title', displayTitle(c))
  );
  li.classList.toggle('checked', box.checked);
  li.addEventListener('click', e => {
    if (e.target !== box) {
      box.checked = !box.checked;
    }
    if (box.checked) {
      forwardSelected.add(c.id);
    } else {
      forwardSelected.delete(c.id);
    }
    li.classList.toggle('checked', box.checked);
    renderForwardCount();
  });
  return li;
}

function renderForwardList() {
  $('forward-list').replaceChildren(
    ...forwardSections().flatMap(([label, list]) => [
      el('li', 'section-head', label),
      ...list.map(forwardRow),
    ])
  );
  renderForwardCount();
}

function renderForwardCount() {
  const n = forwardSelected.size;
  $('forward-count').textContent =
    n === 0 ? 'Pick chats' : `${n} chat${n === 1 ? '' : 's'} selected`;
  $('forward-send').disabled = n === 0 || forwardIsEmpty();
  $('forward-schedule').hidden = forwarding?.kind === 'poll';
  $('forward-schedule').disabled = $('forward-send').disabled;
  const verb = forwarding?.kind === 'poll' ? 'Send' : 'Forward';
  $('forward-send').textContent = n > 1 ? `${verb} to ${n} chats` : verb;
}

function openForward(m) {
  forwarding = { kind: 'message', message: m };
  showForward([]);
  startForwardEdit([m]);
}

// Decision F69: several messages forwarded one by one, or as one message.
function openForwardMany(list, single) {
  if (single) {
    forwarding = {
      kind: 'message',
      message: list[0],
      combine: list.slice(1).map(m => m.id),
    };
    showForward([]);
    startForwardEdit(list);
  } else {
    forwarding = { kind: 'messages', messages: list };
    showForward([]);
  }
}

// The text of several messages as one: each on its own line, in order,
// with mentions and styles moved along.
function combineTexts(list) {
  let body = '';
  const mentions = [];
  const formatting = [];
  for (const m of list) {
    const text = m.body ?? '';
    if (!text) {
      continue;
    }
    if (body) {
      body += '\n';
    }
    const offset = body.length;
    for (const x of m.mentions ?? []) {
      mentions.push({ ...x, start: x.start + offset });
    }
    for (const f of m.formatting ?? []) {
      formatting.push({ ...f, start: f.start + offset });
    }
    body += text;
  }
  return { body, mentions, formatting };
}

// --- forward: edit the text, @mention, drop attachments (decision F32) ---------

// { original, keep: Set of attachment indexes, total, savedSelection }
let forwardEdit = null;

function startForwardEdit(list) {
  // Stickers go as they are, as in Signal.
  if (list.some(m => m.kind !== 'text')) {
    return;
  }
  const items = list.flatMap(m =>
    m.attachments.map((a, index) => ({ m, index, a }))
  );
  forwardEdit = {
    message: list[0],
    combined: list.length > 1,
    items,
    keep: new Set(items.map((_, i) => i)),
    savedSelection: composeSelection,
  };
  composeTarget = $('forward-compose');
  const text = combineTexts(list);
  setCompose(text.body, text.mentions, text.formatting);
  forwardEdit.original = JSON.stringify(composeForSend());
  renderForwardAttachments();
  renderForwardEditNote();
  $('forward-edit').hidden = false;
}

function endForwardEdit() {
  if (!forwardEdit) {
    return;
  }
  closeMentionPicker();
  closeFormatMenu();
  $('format-bar').hidden = true;
  $('forward-compose').replaceChildren();
  composeTarget = null;
  composeSelection = forwardEdit.savedSelection;
  forwardEdit = null;
  $('forward-edit').hidden = true;
}

function renderForwardAttachments() {
  const tray = $('forward-attachments');
  tray.hidden = forwardEdit.items.length === 0;
  tray.replaceChildren(
    ...forwardEdit.items.flatMap(({ m, index: own, a }, index) => {
      if (!forwardEdit.keep.has(index)) {
        return [];
      }
      const tile = el('span', 'draft');
      if (a.hasThumbnail) {
        const img = el('img', 'draft-image');
        img.alt = '';
        img.src = `api/thumbnail?${attachmentParams(m, own, {
          width: String(previewWidth(64)),
        })}`;
        tile.append(img);
      } else {
        tile.classList.add('draft-file');
        tile.append(
          icon('file'),
          el(
            'span',
            'draft-name',
            a.fileName ?? (a.isVoiceMessage ? 'Voice message' : 'File')
          )
        );
      }
      const remove = el('button', 'draft-remove');
      remove.type = 'button';
      remove.title = "Don't forward this";
      remove.setAttribute('aria-label', "Don't forward this");
      remove.append(icon('close'));
      remove.addEventListener('click', () => {
        forwardEdit.keep.delete(index);
        renderForwardAttachments();
        renderForwardCount();
      });
      tile.append(remove);
      return [tile];
    })
  );
}

// Mentions notify only where that person is in the group.
function renderForwardEditNote() {
  const hasMention = readCompose().some(c => c.mention);
  $('forward-mention-note').hidden = !hasMention;
}

function onForwardInput() {
  const box = composeBox();
  if (box.childNodes.length > 0 && readCompose().length === 0) {
    box.replaceChildren();
  }
  updateMentionPicker();
  updateFormatBar();
  renderForwardEditNote();
  renderForwardCount();
}

// The edit to send, or null when the message goes as it is.
function forwardEditPayload() {
  if (!forwardEdit) {
    return null;
  }
  const text = composeForSend();
  const total = forwardEdit.items.length;
  if (
    !forwardEdit.combined &&
    JSON.stringify(text) === forwardEdit.original &&
    forwardEdit.keep.size === total
  ) {
    return null;
  }
  return {
    body: text.body,
    ...(text.mentions.length > 0 ? { mentions: text.mentions } : {}),
    ...(text.formatting.length > 0 ? { formatting: text.formatting } : {}),
    attachmentIndexes: [...forwardEdit.keep].sort((a, b) => a - b),
  };
}

function forwardIsEmpty() {
  return (
    forwardEdit !== null &&
    forwardEdit.keep.size === 0 &&
    composeForSend().body.trim() === ''
  );
}

// Signal can't forward a poll; this sends a new poll with the same question
// and options to each chat instead.
function openPollForward(poll, preselected) {
  forwarding = { kind: 'poll', poll };
  showForward(preselected);
}

function showForward(preselected) {
  const poll = forwarding.kind === 'poll';
  $('forward-title').textContent = poll
    ? 'Send poll'
    : forwarding.kind === 'messages'
      ? `Forward ${forwarding.messages.length} messages`
      : forwarding.combine
        ? 'Forward as one message'
        : 'Forward message';
  $('forward-note').hidden = !poll;
  $('forward-note').textContent = poll
    ? 'Each chat gets its own copy of this poll, with its own votes.'
    : '';
  forwardSelected.clear();
  for (const id of preselected) {
    forwardSelected.add(id);
  }
  $('forward-search').value = '';
  renderForwardList();
  $('forward').hidden = false;
  loadForwardContacts();
  $('forward-search').focus();
}

function closeForward() {
  endForwardEdit();
  forwarding = null;
  $('forward').hidden = true;
}

async function sendForward() {
  if (!forwarding || forwardSelected.size === 0) {
    return;
  }
  const conversationIds = [...forwardSelected];
  const poll = forwarding.kind === 'poll';
  const done = poll ? 'Sent' : 'Forwarded';
  const edit = poll ? null : forwardEditPayload();
  $('forward-send').disabled = true;
  try {
    let results;
    if (poll) {
      ({ results } = await api('api/pollSend', {
        conversationIds,
        ...forwarding.poll,
      }));
    } else if (forwarding.kind === 'messages') {
      // One by one, in order, as Signal forwards a selection.
      const byChat = new Map();
      for (const m of forwarding.messages) {
        const sent = await api('api/forward', {
          messageId: m.id,
          conversationIds,
        });
        for (const r of sent.results) {
          if (!byChat.has(r.conversationId) || !r.ok) {
            byChat.set(r.conversationId, r);
          }
        }
      }
      results = [...byChat.values()];
    } else {
      ({ results } = await api('api/forward', {
        messageId: forwarding.message.id,
        conversationIds,
        ...(edit ? { edit } : {}),
        ...(forwarding.combine ? { combine: forwarding.combine } : {}),
      }));
    }
    const failed = results.filter(r => !r.ok);
    closeForward();
    endSelect();
    if (poll && failed.length < results.length) {
      closePollCompose();
    }
    if (failed.length === 0) {
      toast(
        `${done} to ${results.length} chat${results.length === 1 ? '' : 's'}.`
      );
    } else {
      const names = failed
        .map(r => {
          const c = conversations.get(r.conversationId);
          const why = SEND_ERRORS[r.reason] ?? r.reason ?? 'refused';
          return `${c ? displayTitle(c) : 'A chat'}: ${why}`;
        })
        .join('\n');
      window.alert(
        `${done} to ${results.length - failed.length} of ${results.length} chats. Not sent:\n${names}`
      );
    }
  } catch (error) {
    $('forward-send').disabled = false;
    toast(
      SEND_ERRORS[error.reason] ??
        `Not ${poll ? 'sent' : 'forwarded'} (${error.code ?? error.message}).`
    );
  }
}

$('forward-close').append(icon('close'));
$('forward-close').addEventListener('click', closeForward);
$('forward').addEventListener('click', e => {
  if (e.target === $('forward')) {
    closeForward();
  }
});
$('forward-search').addEventListener('input', renderForwardList);
wireComposeBox($('forward-compose'), onForwardInput);
$('forward-compose').addEventListener('paste', e => {
  e.preventDefault();
  insertPlain(e.clipboardData?.getData('text/plain') ?? '');
});
$('forward-compose').addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    insertNewline();
  }
});
$('forward-send').addEventListener('click', sendForward);
$('forward-schedule').addEventListener('click', openForwardSchedule);

// --- select messages (decision F69) --------------------------------------------
// As Signal's Select: pick messages, then forward or delete them. "Forward
// as one message" joins their text and attachments, in order, into one.

let selecting = null;

function startSelect(m) {
  selecting = new Set([m.id]);
  document.body.classList.add('selecting');
  $('select-bar').hidden = false;
  renderSelection();
}

function endSelect() {
  if (!selecting) {
    return;
  }
  selecting = null;
  document.body.classList.remove('selecting');
  $('select-bar').hidden = true;
  renderSelection();
}

function selectedList() {
  return sortedMessages().filter(m => selecting?.has(m.id));
}

function renderSelection() {
  for (const li of $('message-list').querySelectorAll('li.msg')) {
    li.classList.toggle('selected', Boolean(selecting?.has(li.dataset.id)));
  }
  if (!selecting) {
    return;
  }
  const list = selectedList();
  const n = list.length;
  $('select-count').textContent = `${n} selected`;
  const forwardable = n > 0 && list.every(canForward);
  $('select-forward').disabled = !forwardable;
  const attachments = list.reduce((sum, m) => sum + m.attachments.length, 0);
  $('select-combine').disabled =
    n < 2 ||
    !forwardable ||
    list.some(m => m.kind !== 'text') ||
    attachments > 32;
  $('select-combine').title =
    attachments > 32
      ? 'One message can carry at most 32 attachments'
      : 'Join these into one message, in order';
  $('select-delete').disabled = n === 0;
}

async function deleteSelected() {
  const list = selectedList().filter(m => !starredIds.has(m.id));
  if (list.length === 0) {
    toast('Starred messages stay until you unstar them.');
    return;
  }
  const skipped = selecting.size - list.length;
  const question = `Delete ${list.length} message${list.length === 1 ? '' : 's'} for you?${
    skipped > 0 ? ` (${skipped} starred stay.)` : ''
  }`;
  if (!window.confirm(question)) {
    return;
  }
  let failed = 0;
  for (const m of list) {
    try {
      await api('api/delete', { messageId: m.id, forEveryone: false });
      messages.delete(m.id);
    } catch {
      failed += 1;
    }
  }
  endSelect();
  renderMessages();
  if (failed > 0) {
    toast(`${failed} not deleted.`);
  }
}

$('message-list').addEventListener(
  'click',
  e => {
    if (!selecting) {
      return;
    }
    const li = e.target.closest('li.msg');
    if (!li) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const id = li.dataset.id;
    if (selecting.has(id)) {
      selecting.delete(id);
    } else {
      selecting.add(id);
    }
    renderSelection();
  },
  true
);
$('select-cancel').addEventListener('click', endSelect);
$('select-forward').addEventListener('click', () =>
  openForwardMany(selectedList(), false)
);
$('select-combine').addEventListener('click', () =>
  openForwardMany(selectedList(), true)
);
$('select-delete').addEventListener('click', deleteSelected);

// --- resizable chat list (decision F70) ----------------------------------------
// Drag the line between the chat list and the chat; the width stays in this
// browser. Double-click (or Home on the keyboard) puts it back.

const SIDEBAR_DEFAULT = 320;
const SIDEBAR_MIN = 240;

function clampSidebar(width) {
  const max = Math.max(SIDEBAR_MIN, Math.round(window.innerWidth * 0.7));
  return Math.min(max, Math.max(SIDEBAR_MIN, Math.round(width)));
}

function setSidebarWidth(width, save) {
  const layout = document.querySelector('.layout');
  if (width == null) {
    layout.style.removeProperty('--sidebar-width');
  } else {
    layout.style.setProperty('--sidebar-width', `${clampSidebar(width)}px`);
  }
  if (save) {
    try {
      if (width == null) {
        localStorage.removeItem('sidebarWidth');
      } else {
        localStorage.setItem('sidebarWidth', String(clampSidebar(width)));
      }
    } catch {
      // Private window: the width just isn't remembered.
    }
  }
}

function currentSidebarWidth() {
  return document.querySelector('.sidebar').getBoundingClientRect().width;
}

{
  let saved = null;
  try {
    saved = Number(localStorage.getItem('sidebarWidth')) || null;
  } catch {
    saved = null;
  }
  if (saved) {
    setSidebarWidth(saved, false);
  }
  const resizer = $('column-resizer');
  resizer.addEventListener('pointerdown', e => {
    if (e.button !== 0) {
      return;
    }
    e.preventDefault();
    resizer.setPointerCapture(e.pointerId);
    const left = document
      .querySelector('.sidebar')
      .getBoundingClientRect().left;
    document.body.classList.add('resizing-columns');
    const move = ev => setSidebarWidth(ev.clientX - left, false);
    const up = ev => {
      resizer.removeEventListener('pointermove', move);
      resizer.removeEventListener('pointerup', up);
      resizer.removeEventListener('pointercancel', up);
      document.body.classList.remove('resizing-columns');
      setSidebarWidth(ev.clientX - left, true);
    };
    resizer.addEventListener('pointermove', move);
    resizer.addEventListener('pointerup', up);
    resizer.addEventListener('pointercancel', up);
  });
  resizer.addEventListener('dblclick', () => setSidebarWidth(null, true));
  resizer.addEventListener('keydown', e => {
    const step = e.shiftKey ? 64 : 16;
    if (e.key === 'ArrowLeft') {
      setSidebarWidth(currentSidebarWidth() - step, true);
    } else if (e.key === 'ArrowRight') {
      setSidebarWidth(currentSidebarWidth() + step, true);
    } else if (e.key === 'Home') {
      setSidebarWidth(null, true);
    } else {
      return;
    }
    e.preventDefault();
  });
  window.addEventListener('resize', () => {
    const style = document.querySelector('.layout').style;
    if (style.getPropertyValue('--sidebar-width')) {
      setSidebarWidth(
        parseInt(style.getPropertyValue('--sidebar-width'), 10),
        false
      );
    }
  });
}

// --- polls ---------------------------------------------------------------------

const POLL_MAX_OPTIONS = 10;
const POLL_MAX_LENGTH = 100;

function canSend() {
  return capabilities.includes('messages.send');
}

// As Signal's poll bubble: question, how to vote, then each option with its
// count and a bar against the number of people who voted.
function renderPoll(m) {
  const { poll } = m;
  const box = el('div', `poll${poll.pending ? ' pending' : ''}`);
  box.append(el('div', 'poll-question', poll.question));
  box.append(
    el(
      'div',
      'poll-status',
      poll.ended
        ? 'Final results'
        : poll.allowMultiple
          ? 'Select multiple'
          : 'Select one'
    )
  );
  const voting = !poll.ended && canSend();
  const voted = poll.uniqueVoters > 0;
  poll.options.forEach((option, index) => {
    const row = el(voting ? 'label' : 'div', 'poll-option');
    if (voting) {
      const check = el('input');
      check.type = 'checkbox';
      check.checked = option.mine;
      check.addEventListener('change', () => votePoll(m, index, check.checked));
      row.append(check);
    }
    const main = el('span', 'poll-main');
    const top = el('span', 'poll-top');
    top.append(el('span', 'poll-text', option.text));
    if (voted) {
      const count = el('span', 'poll-count', String(option.voters.length));
      if (poll.ended && option.mine) {
        count.prepend(el('span', 'poll-mine', '✓ '));
      }
      top.append(count);
    }
    const bar = el('span', 'poll-bar');
    const fill = el('span', 'poll-fill');
    fill.style.width = `${voted ? (option.voters.length / poll.uniqueVoters) * 100 : 0}%`;
    bar.append(fill);
    main.append(top, bar);
    row.append(main);
    box.append(row);
  });
  if (voted) {
    const view = el('button', 'poll-view', 'View votes');
    view.type = 'button';
    view.addEventListener('click', () => openPollVotes(m));
    box.append(view);
  } else {
    box.append(el('div', 'poll-none', 'No votes'));
  }
  return box;
}

async function votePoll(m, index, checked) {
  const picked = new Set(
    m.poll.options.flatMap((option, i) => (option.mine ? [i] : []))
  );
  if (checked) {
    if (!m.poll.allowMultiple) {
      picked.clear();
    }
    picked.add(index);
  } else {
    picked.delete(index);
  }
  const optionIndexes = [...picked].sort((a, b) => a - b);
  // Show the vote at once; Signal's update replaces this.
  putMessage({
    ...m,
    poll: {
      ...m.poll,
      pending: true,
      options: m.poll.options.map((option, i) => ({
        ...option,
        mine: picked.has(i),
      })),
    },
  });
  renderMessages();
  try {
    await api('api/pollVote', { messageId: m.id, optionIndexes });
  } catch (error) {
    if (messages.has(m.id)) {
      putMessage(m);
      renderMessages();
    }
    toast(
      SEND_ERRORS[error.reason] ??
        `Vote not sent (${error.code ?? error.message}).`
    );
  }
}

async function endPoll(m) {
  if (!window.confirm('End this poll? No one will be able to vote.')) {
    return;
  }
  try {
    await api('api/pollEnd', { messageId: m.id });
    closePollVotes();
  } catch (error) {
    toast(
      SEND_ERRORS[error.reason] ??
        `Poll not ended (${error.code ?? error.message}).`
    );
  }
}

function voterName(conversationId) {
  return conversations.get(conversationId)?.noteToSelf
    ? 'You'
    : nameOf(conversationId);
}

let pollVotesFor = null;

function openPollVotes(m) {
  pollVotesFor = m.id;
  const { poll } = m;
  const body = $('poll-votes-body');
  body.replaceChildren(el('div', 'poll-votes-question', poll.question));
  poll.options.forEach(option => {
    if (option.voters.length === 0) {
      return;
    }
    const section = el('section', 'poll-votes-option');
    const head = el('div', 'poll-votes-head');
    head.append(
      el('span', '', option.text),
      el(
        'span',
        'sub',
        `${option.voters.length} vote${option.voters.length === 1 ? '' : 's'}`
      )
    );
    section.append(head);
    for (const id of option.voters) {
      const row = el('div', 'poll-voter');
      const who = authorOf(id) ?? { title: voterName(id) };
      row.append(avatar(id, who, 28), el('span', '', voterName(id)));
      section.append(row);
    }
    body.append(section);
  });
  $('poll-votes-foot').hidden = !(poll.canEnd && canSend());
  $('poll-votes').hidden = false;
}

// --- edit history (decision F39) ----------------------------------------------

async function openEditHistory(m) {
  const body = $('edit-history-body');
  body.replaceChildren(el('p', 'setting-note', 'Loading…'));
  $('edit-history').hidden = false;
  let versions;
  try {
    ({ versions } = await api(
      `api/editHistory?${new URLSearchParams({ messageId: m.id })}`
    ));
  } catch (error) {
    body.replaceChildren(
      el(
        'p',
        'setting-note',
        `Couldn't load the edit history (${error.code ?? error.message}).`
      )
    );
    return;
  }
  body.replaceChildren(
    ...versions.map((v, i) => {
      const item = el('div', 'edit-version');
      item.append(renderBody(v));
      const files =
        v.attachmentCount > 0
          ? ` · ${v.attachmentCount} attachment${v.attachmentCount === 1 ? '' : 's'}`
          : '';
      item.append(
        el(
          'div',
          'sub',
          `${i === versions.length - 1 ? 'Sent' : 'Edited'} ${formatTime(v.sentAt)}${files}`
        )
      );
      return item;
    })
  );
}

function closeEditHistory() {
  $('edit-history').hidden = true;
}

$('edit-history-close').append(icon('close'));
$('edit-history-close').addEventListener('click', closeEditHistory);

// --- message info (decision F67) ----------------------------------------------

const RECIPIENT_STATUS_ORDER = [
  'read',
  'viewed',
  'delivered',
  'sent',
  'pending',
  'failed',
  'skipped',
];
const RECIPIENT_STATUS_TEXT = {
  read: 'Read by',
  viewed: 'Viewed by',
  delivered: 'Delivered to',
  sent: 'Sent to',
  pending: 'Sending to',
  failed: 'Not sent to',
  skipped: 'Skipped',
};

function fullTime(ms) {
  return new Date(ms).toLocaleString(
    [],
    hc({
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
    })
  );
}

async function openMessageInfo(m) {
  const body = $('message-info-body');
  body.replaceChildren(el('p', 'setting-note', 'Loading…'));
  $('message-info').hidden = false;
  let info;
  try {
    info = await api(
      `api/messageInfo?${new URLSearchParams({ messageId: m.id })}`
    );
  } catch (error) {
    body.replaceChildren(
      el(
        'p',
        'setting-note',
        `Couldn't load the message info (${error.code ?? error.message}).`
      )
    );
    return;
  }
  const rows = [el('div', 'sub', `Sent ${fullTime(info.sentAt)}`)];
  if (info.receivedAt != null) {
    rows.push(el('div', 'sub', `Received ${fullTime(info.receivedAt)}`));
  }
  if (m.author?.title && info.direction === 'incoming') {
    rows.push(el('div', 'sub', `From ${m.author.title}`));
  }
  const head = el('div', 'edit-version');
  head.append(...rows);
  const sections = [head];
  for (const status of RECIPIENT_STATUS_ORDER) {
    const people = info.recipients.filter(r => r.status === status);
    if (people.length === 0) {
      continue;
    }
    const section = el('div', 'edit-version');
    section.append(el('div', 'info-status', RECIPIENT_STATUS_TEXT[status]));
    for (const r of people) {
      const row = el('div', 'sub', r.title ?? 'Unknown');
      if (r.updatedAt) {
        row.append(` · ${formatTime(r.updatedAt)}`);
      }
      section.append(row);
    }
    sections.push(section);
  }
  body.replaceChildren(...sections);
}

// --- safety number view (decision F81) ---------------------------------------
// As Signal's SafetyNumberViewer: the 60 digits to compare with theirs, and
// "Mark as verified" / "Clear verification".
async function openSafetyNumber(c, note = null) {
  const body = $('safety-number-body');
  body.replaceChildren(el('p', 'setting-note', 'Loading…'));
  $('safety-number').hidden = false;
  let info;
  try {
    info = await api(
      `api/safetyNumber?${new URLSearchParams({ conversationId: c.id })}`
    );
  } catch (error) {
    body.replaceChildren(
      el(
        'p',
        'setting-note',
        `Couldn't load the safety number (${error.code ?? error.message}).`
      )
    );
    return;
  }
  if (!info.available) {
    body.replaceChildren(
      el(
        'p',
        'setting-note',
        `You'll be able to see your safety number with ${c.title} after you exchange messages.`
      )
    );
    return;
  }
  const grid = el('div', 'safety-number-grid');
  for (const block of info.numberBlocks) {
    grid.append(el('span', '', block));
  }
  const rows = [];
  if (note) {
    rows.push(el('p', 'setting-note', note));
  }
  rows.push(
    el(
      'p',
      'setting-note',
      `To verify end-to-end encryption with ${c.title}, compare these numbers with the ones on their device.`
    ),
    grid
  );
  if (info.verified) {
    rows.push(
      el('p', 'sub safety-verified', `✓ You marked ${c.title} as verified`)
    );
  }
  if (capabilities.includes('identity.manage')) {
    const toggle = el(
      'button',
      'setting-button primary',
      info.verified ? 'Clear verification' : 'Mark as verified'
    );
    toggle.type = 'button';
    toggle.addEventListener('click', async () => {
      toggle.disabled = true;
      try {
        const result = await api('api/safetyNumber/verified', {
          conversationId: c.id,
          verified: !info.verified,
        });
        await openSafetyNumber(
          c,
          result.changed
            ? `${c.title}'s safety number just changed. Compare the new one before you mark it verified.`
            : null
        );
      } catch (error) {
        toggle.disabled = false;
        toast(`Couldn't change verification (${error.code ?? error.message}).`);
      }
    });
    const actions = el('div', 'details-actions');
    actions.append(toggle);
    rows.push(actions);
  }
  body.replaceChildren(...rows);
}

function closeSafetyNumber() {
  $('safety-number').hidden = true;
}

$('safety-number-close').append(icon('close'));
$('safety-number-close').addEventListener('click', closeSafetyNumber);

// --- chat tools (decision F82) ---------------------------------------------
// As Backchannel Android's ChatFilter and ChatExport: jump to a date, one
// person's messages, and the whole chat saved to a file in this browser.

let chatToolRun = 0;

function openChatTool(title, ...children) {
  chatToolRun += 1;
  $('chat-tool-title').textContent = title;
  $('chat-tool-body').replaceChildren(...children);
  $('chat-tool').hidden = false;
  return chatToolRun;
}

function closeChatTool() {
  chatToolRun += 1;
  $('chat-tool').hidden = true;
}

$('chat-tool-close').append(icon('close'));
$('chat-tool-close').addEventListener('click', closeChatTool);
$('chat-tool').addEventListener('click', e => {
  if (e.target === $('chat-tool')) {
    closeChatTool();
  }
});

function scanMessages(conversationId, params) {
  return api(
    `api/messages/scan?${new URLSearchParams({
      conversationId,
      ...Object.fromEntries(
        Object.entries(params).filter(([, v]) => v != null && v !== '')
      ),
    })}`
  );
}

function arrivedAt(m) {
  return m.receivedAt ?? m.sentAt;
}

function localDateValue(ms) {
  const d = new Date(ms);
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function openJumpToDate(c) {
  const input = el('input', 'setting-input');
  input.type = 'date';
  input.max = localDateValue(Date.now());
  input.value = input.max;
  const go = el('button', 'setting-button primary', 'Go');
  go.type = 'button';
  const status = el('p', 'setting-note', '');
  const run = openChatTool(
    'Jump to date',
    el(
      'p',
      'setting-note',
      'Shows the chat from the first message of that day.'
    ),
    input,
    status,
    go
  );
  go.addEventListener('click', async () => {
    if (!input.value) {
      return;
    }
    const [y, mo, d] = input.value.split('-').map(Number);
    const start = new Date(y, mo - 1, d).getTime();
    const end = new Date(y, mo - 1, d + 1).getTime() - 1;
    go.disabled = true;
    status.textContent = 'Looking…';
    try {
      const { messages: found } = await scanMessages(c.id, {
        before: end,
        limit: 100,
      });
      if (run !== chatToolRun) {
        return;
      }
      if (found.length === 0) {
        status.textContent = 'No messages on or before that day.';
        go.disabled = false;
        return;
      }
      const sameDay = found.filter(m => arrivedAt(m) >= start);
      const target = sameDay.at(-1) ?? found[0];
      closeChatTool();
      await jumpToMessage({ conversationId: c.id, id: target.id });
      if (sameDay.length === 0) {
        toast('No messages that day; this is the closest one before it.');
      }
    } catch (error) {
      status.textContent = `Couldn't look (${error.code ?? error.message}).`;
      go.disabled = false;
    }
  });
}

async function openMessagesFrom(c) {
  const list = el('ul', 'chat-tool-list');
  const run = openChatTool('Messages from…', list);
  const members = await loadMembers(c.id);
  if (run !== chatToolRun) {
    return;
  }
  const people = [
    ...members.map(member => ({
      id: member.conversationId,
      title: member.author.title,
      chat: {
        id: member.conversationId,
        type: 'direct',
        title: member.author.title,
        avatarColor: member.author.avatarColor,
        avatarVersion: member.author.avatarVersion,
      },
    })),
  ].sort((a, b) => a.title.localeCompare(b.title));
  const own = [...conversations.values()].find(x => x.noteToSelf);
  if (own) {
    people.unshift({ id: own.id, title: 'You', chat: own });
  }
  list.replaceChildren(
    ...people.map(person => {
      const li = el('li', 'clickable');
      li.append(
        conversationAvatar(person.chat, 32),
        el('span', 'title', person.title)
      );
      li.addEventListener('click', () => showMessagesFrom(c, person));
      return li;
    })
  );
}

function showMessagesFrom(c, person) {
  const filter = el('input', 'setting-input');
  filter.type = 'search';
  filter.placeholder = 'Filter by text';
  const list = el('ul', 'chat-tool-list');
  const more = el('button', 'setting-button', 'Look further back');
  more.type = 'button';
  more.hidden = true;
  const run = openChatTool(`Messages from ${person.title}`, filter, list, more);
  let cursor = null;
  let query = '';
  let shown = 0;
  const load = async (fresh = false) => {
    if (fresh) {
      cursor = null;
      shown = 0;
      list.replaceChildren(el('li', 'sub', 'Looking…'));
    }
    more.disabled = true;
    const asked = query;
    try {
      const page = await scanMessages(c.id, {
        authorId: person.id,
        text: query,
        cursor,
        limit: 50,
      });
      if (run !== chatToolRun || asked !== query) {
        return;
      }
      if (fresh) {
        list.replaceChildren();
      }
      for (const m of page.messages.map(withoutMarkers)) {
        const li = el('li', 'clickable');
        li.append(
          el('span', 'sub', fullTime(arrivedAt(m))),
          el('span', 'title', summarize(m))
        );
        li.addEventListener('click', async () => {
          closeChatTool();
          await jumpToMessage({ conversationId: c.id, id: m.id });
        });
        list.append(li);
        shown += 1;
      }
      cursor = page.nextCursor;
      more.hidden = !cursor;
      more.disabled = false;
      if (shown === 0 && !cursor) {
        list.replaceChildren(el('li', 'sub', 'No messages found.'));
      } else if (shown === 0) {
        list.replaceChildren(
          el('li', 'sub', 'None in the latest messages yet.')
        );
      }
    } catch (error) {
      list.replaceChildren(
        el('li', 'sub', `Couldn't look (${error.code ?? error.message}).`)
      );
    }
  };
  let timer = null;
  filter.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      query = filter.value.trim();
      load(true);
    }, 300);
  });
  more.addEventListener('click', () => load());
  load(true);
  filter.focus();
}

// A ZIP file with no compression (photos are compressed already).
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function zipFiles(files) {
  const encoder = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  const now = new Date();
  const time =
    (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date =
    ((now.getFullYear() - 1980) << 9) |
    ((now.getMonth() + 1) << 5) |
    now.getDate();
  for (const { name, bytes } of files) {
    const nameBytes = encoder.encode(name);
    const crc = crc32(bytes);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true);
    local.setUint16(10, time, true);
    local.setUint16(12, date, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, bytes.length, true);
    local.setUint32(22, bytes.length, true);
    local.setUint16(26, nameBytes.length, true);
    parts.push(local, nameBytes, bytes);
    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true);
    entry.setUint16(6, 20, true);
    entry.setUint16(8, 0x0800, true);
    entry.setUint16(12, time, true);
    entry.setUint16(14, date, true);
    entry.setUint32(16, crc, true);
    entry.setUint32(20, bytes.length, true);
    entry.setUint32(24, bytes.length, true);
    entry.setUint16(28, nameBytes.length, true);
    entry.setUint32(42, offset, true);
    central.push(entry, nameBytes);
    offset += 30 + nameBytes.length + bytes.length;
  }
  const size = central.reduce((n, p) => n + p.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end], { type: 'application/zip' });
}

function escapeHtml(text) {
  return String(text).replace(
    /[&<>"']/g,
    ch =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        ch
      ]
  );
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = el('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function exportFileStem(c) {
  const name = displayTitle(c)
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '')
    .trim();
  return `${name || 'chat'} ${localDateValue(Date.now())}`;
}

function openExportChat(c) {
  const html = el(
    'button',
    'setting-button primary',
    'Web page with photos (.zip)'
  );
  html.type = 'button';
  const text = el('button', 'setting-button', 'Plain text (.txt)');
  text.type = 'button';
  const status = el('p', 'setting-note', '');
  const actions = el('div', 'details-actions');
  actions.append(html, text);
  const run = openChatTool(
    `Export ${displayTitle(c)}`,
    el(
      'p',
      'setting-note',
      'Saves the whole chat to a file on this computer. Nothing is uploaded anywhere.'
    ),
    actions,
    status
  );
  const start = async withPhotos => {
    html.disabled = true;
    text.disabled = true;
    try {
      const all = [];
      let cursor = null;
      do {
        // oxlint-disable-next-line no-await-in-loop
        const page = await scanMessages(c.id, { cursor, limit: 100 });
        if (run !== chatToolRun) {
          return;
        }
        all.push(...page.messages.map(withoutMarkers));
        cursor = page.nextCursor;
        status.textContent = `Read ${all.length} messages…`;
      } while (cursor);
      all.reverse();
      const stem = exportFileStem(c);
      if (!withPhotos) {
        downloadBlob(
          new Blob([chatAsText(c, all)], { type: 'text/plain;charset=utf-8' }),
          `${stem}.txt`
        );
      } else {
        const files = [];
        const media = new Map();
        let n = 0;
        for (const m of all) {
          for (const [index, a] of (m.attachments ?? []).entries()) {
            if (!/^image\//.test(a.contentType ?? '')) {
              continue;
            }
            n += 1;
            status.textContent = `Saving photo ${n}…`;
            try {
              // oxlint-disable-next-line no-await-in-loop
              const res = await fetch(attachmentUrl(m, index, a));
              if (!res.ok) {
                continue;
              }
              // oxlint-disable-next-line no-await-in-loop
              const bytes = new Uint8Array(await res.arrayBuffer());
              const name = `media/${n}-${saveName(m, a).replace(/[\\/]/g, '_')}`;
              files.push({ name, bytes });
              media.set(`${m.id}:${index}`, name);
            } catch {
              // Not downloaded in Signal; listed by name instead.
            }
            if (run !== chatToolRun) {
              return;
            }
          }
        }
        files.unshift({
          name: 'index.html',
          bytes: new TextEncoder().encode(chatAsHtml(c, all, media)),
        });
        downloadBlob(zipFiles(files), `${stem}.zip`);
      }
      status.textContent = `Exported ${all.length} messages.`;
    } catch (error) {
      status.textContent = `Couldn't export (${error.code ?? error.message}).`;
    }
    html.disabled = false;
    text.disabled = false;
  };
  html.addEventListener('click', () => start(true));
  text.addEventListener('click', () => start(false));
}

function exportAuthor(m) {
  return m.direction === 'outgoing' ? 'You' : (m.author?.title ?? 'Unknown');
}

function chatAsText(c, all) {
  const lines = [`${displayTitle(c)}, exported ${fullTime(Date.now())}`, ''];
  for (const m of all) {
    const files = describeAttachments(m.attachments ?? []);
    const body = summarize(m);
    lines.push(
      `[${fullTime(arrivedAt(m))}] ${exportAuthor(m)}: ${body}` +
        (m.body && files.length ? ` [${files.join(', ')}]` : '')
    );
  }
  return lines.join('\n') + '\n';
}

function chatAsHtml(c, all, media) {
  const rows = [];
  let day = null;
  for (const m of all) {
    const when = arrivedAt(m);
    const thisDay = new Date(when).toDateString();
    if (thisDay !== day) {
      day = thisDay;
      rows.push(
        `<h2>${escapeHtml(new Date(when).toLocaleDateString([], { dateStyle: 'full' }))}</h2>`
      );
    }
    const pics = (m.attachments ?? [])
      .map((a, i) => media.get(`${m.id}:${i}`))
      .filter(Boolean)
      .map(
        src =>
          `<a href="${escapeHtml(src)}"><img src="${escapeHtml(src)}" alt=""></a>`
      )
      .join('');
    const files = (m.attachments ?? [])
      .filter((a, i) => !media.has(`${m.id}:${i}`))
      .map(
        a =>
          `<div class="file">${escapeHtml(a.fileName ?? a.contentType ?? 'Attachment')}</div>`
      )
      .join('');
    const text = m.body || m.kind !== 'text' ? summarize(m) : '';
    rows.push(
      `<div class="msg ${m.direction === 'outgoing' ? 'out' : 'in'}"><div class="who">${escapeHtml(exportAuthor(m))} <span>${escapeHtml(formatTime(when))}</span></div>${pics}${files}${text ? `<div class="text">${escapeHtml(text)}</div>` : ''}</div>`
    );
  }
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(displayTitle(c))}</title>
<style>
body{font-family:system-ui,sans-serif;max-width:760px;margin:24px auto;padding:0 12px;background:#f6f6f6;color:#1b1b1b}
h1{font-size:22px}h2{font-size:13px;color:#666;text-align:center;margin:24px 0 8px}
.msg{background:#fff;border-radius:14px;padding:8px 12px;margin:6px 0;max-width:80%}
.msg.out{background:#dbe5ff;margin-left:auto}
.who{font-size:12px;font-weight:600;margin-bottom:2px}.who span{font-weight:400;color:#666}
.text{white-space:pre-wrap;overflow-wrap:anywhere}
img{max-width:100%;border-radius:8px;display:block;margin:4px 0}
.file{font-size:13px;color:#444}
</style></head><body>
<h1>${escapeHtml(displayTitle(c))}</h1>
<p>Exported ${escapeHtml(fullTime(Date.now()))} from Backchannel.</p>
${rows.join('\n')}
</body></html>
`;
}

function closeMessageInfo() {
  $('message-info').hidden = true;
}

$('message-info-close').append(icon('close'));
$('message-info-close').addEventListener('click', closeMessageInfo);

function closePollVotes() {
  pollVotesFor = null;
  $('poll-votes').hidden = true;
}

function pollOptionInput(value = '') {
  const input = el('input');
  input.autocomplete = 'off';
  input.placeholder = 'Option';
  input.value = value;
  input.addEventListener('input', syncPollOptions);
  return input;
}

// Like Signal's dialog: there is always one empty option to type into, up to
// ten; emptied options in the middle go away.
function syncPollOptions() {
  const box = $('poll-option-inputs');
  const inputs = [...box.children];
  inputs.forEach((input, i) => {
    if (
      input.value === '' &&
      i < inputs.length - 1 &&
      inputs.length > 2 &&
      document.activeElement !== input
    ) {
      input.remove();
    }
  });
  const left = [...box.children];
  const last = left[left.length - 1];
  if (last.value !== '' && left.length < POLL_MAX_OPTIONS) {
    box.append(pollOptionInput());
  }
  while (box.children.length < 2) {
    box.append(pollOptionInput());
  }
  $('poll-send').disabled = !readPollForm();
}

function graphemes(text) {
  return [...segmenter.segment(text)].length;
}

// The poll as typed, or null if Signal would not send it yet.
function readPollForm() {
  const question = $('poll-question').value.trim();
  const options = [...$('poll-option-inputs').children]
    .map(input => input.value.trim())
    .filter(Boolean);
  if (
    !question ||
    graphemes(question) > POLL_MAX_LENGTH ||
    options.length < 2 ||
    options.some(option => graphemes(option) > POLL_MAX_LENGTH)
  ) {
    return null;
  }
  return { question, options, allowMultiple: $('poll-multiple').checked };
}

function openPollCompose() {
  $('poll-question').value = '';
  $('poll-multiple').checked = false;
  $('poll-option-inputs').replaceChildren(pollOptionInput(), pollOptionInput());
  $('poll-send').disabled = true;
  $('poll-compose').hidden = false;
  $('poll-question').focus();
}

function closePollCompose() {
  $('poll-compose').hidden = true;
}

async function sendPollHere() {
  const poll = readPollForm();
  if (!poll || !selectedId) {
    return;
  }
  $('poll-send').disabled = true;
  try {
    const { results } = await api('api/pollSend', {
      conversationIds: [selectedId],
      ...poll,
    });
    const [result] = results;
    if (result?.ok) {
      closePollCompose();
    } else {
      $('poll-send').disabled = false;
      toast(SEND_ERRORS[result?.reason] ?? 'Poll not sent.');
    }
  } catch (error) {
    $('poll-send').disabled = false;
    toast(
      SEND_ERRORS[error.reason] ??
        `Poll not sent (${error.code ?? error.message}).`
    );
  }
}

$('record').append(icon('mic'));
$('record').addEventListener('click', startRecording);
$('record-cancel').append(icon('trash'));
$('record-cancel').addEventListener('click', cancelRecording);
$('record-send').addEventListener('click', () =>
  recording ? stopRecording({ send: true }) : sendVoiceDraft()
);
// As Signal: leaving the window keeps the recording as a draft.
window.addEventListener('blur', () => {
  if (recording) {
    stopRecording({ send: false });
  }
});
$('compose-open').append(icon('edit'));
$('compose-open').addEventListener('click', openNewChat);
$('new-chat-close').append(icon('close'));
$('new-chat-close').addEventListener('click', closeNewChat);
$('new-chat-back').append(icon('back'));
$('new-chat-back').addEventListener('click', () =>
  showComposeStep(composeStep === 'info' ? 'members' : 'chat')
);
$('new-chat-search').addEventListener('input', renderComposeList);
$('new-chat-search').addEventListener('keydown', e => {
  const query = $('new-chat-search').value.trim();
  if (e.key === 'Enter' && composeStep === 'chat' && looksFindable(query)) {
    findAndOpen(query);
  }
});
$('new-chat-next').addEventListener('click', composeNext);
$('new-group-name').addEventListener('input', updateGroupNext);
$('new-group-name').addEventListener('keydown', e => {
  if (e.key === 'Enter') {
    composeNext();
  }
});
$('new-group-photo').addEventListener('click', () =>
  $('new-group-photo-input').click()
);
$('new-group-photo-input').addEventListener('change', () => {
  const [file] = $('new-group-photo-input').files;
  $('new-group-photo-input').value = '';
  if (!file) {
    return;
  }
  if (file.size > 600 * 1024) {
    toast('That photo is too large (600 KB at most).');
    return;
  }
  clearGroupPhoto();
  groupPhoto = file;
  groupPhotoUrl = URL.createObjectURL(file);
  renderGroupPhoto();
});
$('new-chat').addEventListener('click', e => {
  if (e.target === $('new-chat')) {
    closeNewChat();
  }
});
$('poll-open').append(icon('poll'));
$('poll-open').addEventListener('click', openPollCompose);
$('poll-compose-close').append(icon('close'));
$('poll-compose-close').addEventListener('click', () => closePollCompose());
$('poll-question').addEventListener('input', syncPollOptions);
$('poll-multiple').addEventListener('change', syncPollOptions);
$('poll-option-inputs').addEventListener('focusout', () =>
  setTimeout(syncPollOptions)
);
$('poll-compose').addEventListener('submit', e => {
  e.preventDefault();
  sendPollHere();
});
$('poll-choose').addEventListener('click', () => {
  const poll = readPollForm();
  if (!poll) {
    toast('Add a question and at least two options.');
    return;
  }
  openPollForward(poll, selectedId ? [selectedId] : []);
});
$('poll-votes-close').append(icon('close'));
$('poll-votes-close').addEventListener('click', closePollVotes);
$('poll-end').addEventListener('click', () => {
  const m = messages.get(pollVotesFor);
  if (m) {
    endPoll(m);
  }
});
for (const id of ['poll-compose', 'poll-votes']) {
  $(id).addEventListener('click', e => {
    if (e.target === $(id)) {
      $(id).hidden = true;
    }
  });
}

// --- narrow windows ------------------------------------------------------------

// Below the breakpoint the chat list shows photos only, as Signal's does;
// search opens it full width over the chat.
function collapseSidebar() {
  document.querySelector('.sidebar').classList.remove('expanded');
}

$('chat').addEventListener('pointerdown', collapseSidebar);
$('search-open').append(icon('search'));
$('search-open').addEventListener('click', () => {
  document.querySelector('.sidebar').classList.add('expanded');
  $('search').focus();
});

$('composer').addEventListener('submit', e => {
  e.preventDefault();
  if (sendHeld) {
    sendHeld = false;
    return;
  }
  sendCurrent();
});
// Hold or right-click Send to schedule (decision F29).
let sendHeld = false;
let sendHoldTimer = null;
$('send').addEventListener('contextmenu', e => {
  e.preventDefault();
  openSchedule();
});
$('send').addEventListener('pointerdown', e => {
  sendHeld = false;
  if (e.pointerType !== 'mouse') {
    sendHoldTimer = setTimeout(() => {
      sendHeld = true;
      openSchedule();
    }, 500);
  }
});
for (const type of ['pointerup', 'pointerleave', 'pointercancel']) {
  $('send').addEventListener(type, () => clearTimeout(sendHoldTimer));
}
$('schedule-close').append(icon('close'));
$('schedule-close').addEventListener('click', closeSchedule);
$('schedule').addEventListener('click', e => {
  if (e.target === $('schedule')) {
    closeSchedule();
  }
});
$('schedule-send').addEventListener('click', () => {
  const value = $('schedule-at').value;
  pickScheduleTime(value ? new Date(value).getTime() : NaN);
});
$('schedule-at').addEventListener('keydown', e => {
  if (e.key === 'Enter') {
    e.preventDefault();
    $('schedule-send').click();
  }
});
$('scheduled-open').prepend(icon('clock'));
$('scheduled-open').addEventListener('click', openScheduledList);
$('scheduled-close').append(icon('close'));
$('scheduled-close').addEventListener('click', closeScheduledList);
$('scheduled').addEventListener('click', e => {
  if (e.target === $('scheduled')) {
    closeScheduledList();
  }
});
$('compose').addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    sendCurrent();
  } else if (e.key === 'Escape' && (replyTo || editing)) {
    cancelReply();
  }
});
$('older').addEventListener('click', () => loadMessages({ older: true }));
$('newer-load').addEventListener('click', loadNewer);
$('to-newest').prepend(icon('down'));
$('to-newest').addEventListener('click', goToNewest);
$('latest').addEventListener('click', showLatest);
$('search').addEventListener('input', () => {
  scheduleSearch();
  renderConversations();
});
$('search').addEventListener('keydown', e => {
  if (e.key === 'Escape' && searchScope && $('search').value === '') {
    endChatSearch();
  }
});
$('filter-unread').append(icon('filter'));
$('filter-unread').addEventListener('click', () =>
  setListFilter(listFilter, !unreadOnly)
);
$('banner-action').addEventListener('click', () =>
  api('api/retry', {}).catch(() => {})
);
$('reply-cancel').append(icon('close'));
$('compose-preview-close').append(icon('close'));
$('compose-preview-close').addEventListener('click', dismissLinkPreview);
$('lightbox-close').append(icon('close'));
$('lightbox-save').append(icon('download'));
$('lightbox-delete').append(icon('trash'));
$('lightbox-delete').addEventListener('click', deleteLightboxItem);
$('lightbox-close').addEventListener('click', closeLightbox);
$('lightbox-reply').append(icon('reply'));
$('lightbox-reply').addEventListener('click', openPhotoReply);
$('lightbox-reply-form').addEventListener('submit', e => {
  e.preventDefault();
  sendPhotoReply($('lightbox-reply-text').value);
});
$('lightbox-reply-attach').append(icon('attach'));
$('lightbox-reply-attach').addEventListener('click', () =>
  $('lightbox-reply-input').click()
);
$('lightbox-reply-input').addEventListener('change', () => {
  addPhotoReplyFiles([...$('lightbox-reply-input').files]);
  $('lightbox-reply-input').value = '';
});
$('lightbox-reply-immich').append(icon('media'));
$('lightbox-reply-immich').addEventListener('click', () =>
  openImmich(addPhotoReplyFiles)
);
$('lightbox-reply-sticker').append(icon('sticker'));
$('lightbox-reply-sticker').addEventListener('click', ev => {
  ev.stopPropagation();
  if (!$('sticker-picker').hidden) {
    closePopovers();
    return;
  }
  openStickerPicker($('lightbox-reply-sticker'), (packId, stickerId) =>
    sendPhotoReply($('lightbox-reply-text').value, { packId, stickerId })
  );
});
$('lightbox-reply-gif').addEventListener('click', ev => {
  ev.stopPropagation();
  if (!$('gif-picker').hidden) {
    closePopovers();
    return;
  }
  openGifPicker($('lightbox-reply-gif'), file => addPhotoReplyFiles([file]));
});
$('lightbox-reply-emoji').append(icon('react'));
$('lightbox-reply-emoji').addEventListener('click', ev => {
  ev.stopPropagation();
  if (!$('emoji-picker').hidden) {
    closePopovers();
    return;
  }
  openEmojiPicker($('lightbox-reply-emoji'), e => {
    const input = $('lightbox-reply-text');
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? start;
    input.setRangeText(e, start, end, 'end');
    input.focus();
    api('api/emojiUsed', { emoji: e }).catch(() => {});
  });
});
$('lightbox-reply-text').addEventListener('paste', e => {
  const files = [...(e.clipboardData?.files ?? [])];
  if (files.length > 0) {
    e.preventDefault();
    addPhotoReplyFiles(files);
  }
});
$('lightbox-goto').append(icon('goto'));
$('lightbox-goto').addEventListener('click', () => {
  const m = lightbox?.gallery;
  if (m) {
    closeLightbox();
    closeGallery();
    jumpToMessage(m);
  }
});
$('gallery-close').append(icon('close'));
$('gallery-close').addEventListener('click', closeGallery);
$('gallery').addEventListener('click', e => {
  if (e.target === $('gallery')) {
    closeGallery();
  }
});
let gallerySearchTimer = null;
$('gallery-search').addEventListener('input', () => {
  clearTimeout(gallerySearchTimer);
  gallerySearchTimer = setTimeout(() => {
    if (!gallery) {
      return;
    }
    gallery.query = $('gallery-search').value.trim().toLowerCase();
    renderGallery();
    if (gallery.query) {
      loadGalleryPage();
    }
  }, 250);
});
$('gallery-tabs').replaceChildren(
  ...GALLERY_TABS.map(([kind, label]) => {
    const tab = el('button', 'gallery-tab', label);
    tab.type = 'button';
    tab.dataset.kind = kind;
    tab.addEventListener('click', () => {
      if (gallery && gallery.kind !== kind) {
        showGalleryTab(kind);
      }
    });
    return tab;
  })
);
$('gallery-body').addEventListener(
  'scroll',
  () => {
    const body = $('gallery-body');
    if (body.scrollHeight - body.scrollTop - body.clientHeight < 300) {
      loadGalleryPage();
    }
  },
  { passive: true }
);
$('lightbox-prev').append(icon('back'));
$('lightbox-next').append(icon('next'));
$('lightbox-prev').addEventListener('click', () => stepLightbox(-1));
$('lightbox-next').addEventListener('click', () => stepLightbox(1));
document.addEventListener('keydown', e => {
  if (
    !lightbox ||
    e.altKey ||
    e.ctrlKey ||
    e.metaKey ||
    e.target === $('lightbox-reply-text')
  ) {
    return;
  }
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault();
    stepLightbox(e.key === 'ArrowLeft' ? -1 : 1);
  }
});
// A swipe on a touch screen.
let swipeFrom = null;
let swiped = false;
$('lightbox-stage').addEventListener('pointerdown', e => {
  swipeFrom = e.pointerType === 'mouse' || zoom ? null : e.clientX;
  swiped = false;
});
$('lightbox-stage').addEventListener('pointerup', e => {
  if (swipeFrom !== null && Math.abs(e.clientX - swipeFrom) > 50) {
    // Not also a tap that closes the viewer.
    swiped = true;
    stepLightbox(e.clientX < swipeFrom ? 1 : -1);
  }
  swipeFrom = null;
});
$('lightbox').addEventListener('click', e => {
  if (swiped) {
    swiped = false;
    return;
  }
  // A click while zoomed (or the end of a drag) doesn't close the viewer.
  if (zoom && e.target.closest('#lightbox-stage')) {
    return;
  }
  if (
    e.target === $('lightbox') ||
    e.target === $('lightbox-stage') ||
    e.target.classList.contains('lightbox-main')
  ) {
    closeLightbox();
  }
});
// As Signal Desktop (8.40): Alt+Up/Down opens the chat above or below in
// the list, from anywhere on the page; with Shift, the next unread one.
document.addEventListener('keydown', e => {
  if (
    !e.altKey ||
    e.ctrlKey ||
    e.metaKey ||
    lightbox ||
    (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')
  ) {
    return;
  }
  const list = sortedConversations();
  if (list.length === 0) {
    return;
  }
  e.preventDefault();
  const step = e.key === 'ArrowUp' ? -1 : 1;
  const at = list.findIndex(c => c.id === selectedId);
  for (
    let i = at === -1 ? (step > 0 ? 0 : list.length - 1) : at + step;
    i >= 0 && i < list.length;
    i += step
  ) {
    const c = list[i];
    if (!e.shiftKey || c.unreadCount > 0 || c.markedUnread) {
      selectConversation(c.id);
      return;
    }
  }
});
$('reply-cancel').addEventListener('click', cancelReply);
document.addEventListener('click', e => {
  if (!e.target.closest?.('.popover')) {
    closePopovers();
  }
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && recording) {
    cancelRecording();
    return;
  }
  if (e.key === 'Escape') {
    closePopovers();
    if (lightbox && !$('immich').hidden) {
      closeImmich();
      return;
    }
    if (lightbox && !$('lightbox-reply-form').hidden) {
      closePhotoReply();
      return;
    }
    if (lightbox && zoom) {
      endZoom();
      return;
    }
    if (lightbox) {
      closeLightbox();
      return;
    }
    if (!$('gallery').hidden) {
      closeGallery();
    } else if (!$('schedule').hidden) {
      closeSchedule();
    } else if (!$('scheduled').hidden) {
      closeScheduledList();
    } else if (!$('contact-chooser').hidden) {
      closeContactChooser();
    } else if (!$('whats-new').hidden) {
      closeWhatsNew();
    } else if (!$('immich').hidden) {
      closeImmich();
    } else if (selecting && $('forward').hidden) {
      endSelect();
    } else if (!$('starred').hidden) {
      closeStarred();
    } else if (!$('chat-tool').hidden) {
      closeChatTool();
    } else if (!$('safety-number').hidden) {
      closeSafetyNumber();
    } else if (!$('block-chooser').hidden) {
      closeBlockChooser();
    } else if (!$('forward').hidden) {
      closeForward();
    } else if (!$('new-chat').hidden) {
      closeNewChat();
    } else {
      closePollCompose();
      closePollVotes();
      closeEditHistory();
      closeMessageInfo();
      closeSettings();
      closeDetails();
    }
    collapseSidebar();
  }
});
$('messages').addEventListener('scroll', closePopovers, { passive: true });
// As Signal: reaching the newest message marks the chat read.
$('messages').addEventListener(
  'scroll',
  () => {
    const box = $('messages');
    renderToNewest();
    if (box.scrollHeight - box.scrollTop - box.clientHeight < 80) {
      if (newerCursor === null) {
        maybeMarkRead();
      } else {
        loadNewer();
      }
    }
  },
  { passive: true }
);
// Rambox may not move window focus on a click into the page.
document.addEventListener('pointerdown', () => setTimeout(maybeMarkRead, 0));
window.addEventListener('focus', maybeMarkRead);
// Folders made or changed in Signal show up when you come back to the page.
window.addEventListener('focus', () => {
  if (bridgeState === 'ready') {
    loadChatFolders().catch(() => {});
  }
});
document.addEventListener('visibilitychange', maybeMarkRead);
// Relative times in the list ("5m") move on.
setInterval(() => {
  if (conversations.size > 0) {
    renderConversations();
  }
}, 60_000);

renderBanner();
connectEvents();
