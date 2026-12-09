// Copyright 2026 Mike Simone
// SPDX-License-Identifier: AGPL-3.0-only

// Group backgrounds (decision F71), as Backchannel Android: a group admin
// sends a photo ending in the marker U+2063 U+2061, and Backchannel shows
// it behind that group's chat. A text-only marker message removes it. Only
// an admin's marker counts. The helper keeps which message holds each
// group's background in its config folder (group-backgrounds.json, mode
// 0600), so every open page shows the same one. The message stays in
// Signal (hidden on the page), and its photo is served from there.

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

export const GROUP_BACKGROUND_MARKER = '⁣⁡';
export const BACKGROUND_SET_TEXT = 'New group background (Backchannel)';
export const BACKGROUND_REMOVED_TEXT = 'Group background removed (Backchannel)';

export function isBackgroundMessage(message) {
  return Boolean(message?.body?.endsWith(GROUP_BACKGROUND_MARKER));
}

function firstImageIndex(message) {
  return (message.attachments ?? []).findIndex(a =>
    a?.contentType?.startsWith('image/')
  );
}

export class GroupBackgrounds {
  #file;
  #bridge;
  #onChange;
  // conversationId -> { messageId, attachmentIndex, sentAt }
  #map = new Map();

  constructor(file, { bridge, onChange } = {}) {
    this.#file = file;
    this.#bridge = bridge;
    this.#onChange = onChange ?? (() => {});
    if (file && existsSync(file)) {
      try {
        const data = JSON.parse(readFileSync(file, 'utf8'));
        for (const [id, entry] of Object.entries(data ?? {})) {
          if (
            typeof entry?.messageId === 'string' &&
            Number.isInteger(entry.attachmentIndex)
          ) {
            this.#map.set(id, {
              messageId: entry.messageId,
              attachmentIndex: entry.attachmentIndex,
              sentAt: Number(entry.sentAt) || 0,
            });
          }
        }
      } catch {
        this.#map.clear();
      }
    }
  }

  all() {
    return Object.fromEntries(this.#map);
  }

  #save() {
    if (!this.#file) {
      return;
    }
    const tmp = `${this.#file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.all()), { mode: 0o600 });
    renameSync(tmp, this.#file);
  }

  async #isAdmin(conversationId, authorId) {
    try {
      const { details } = await this.#bridge.call('conversations.getDetails', {
        conversationId,
      });
      return Boolean(
        details?.members?.some(
          m => m.admin && (m.conversationId === authorId || (!authorId && m.me))
        )
      );
    } catch {
      return false;
    }
  }

  // Called for every new message; ignores all but admins' marker messages.
  async handle(message, conversation) {
    if (!isBackgroundMessage(message) || conversation?.type !== 'group') {
      return;
    }
    const current = this.#map.get(message.conversationId);
    // An older marker never replaces a newer one.
    if (current && current.sentAt > message.sentAt) {
      return;
    }
    const authorId =
      message.direction === 'outgoing' ? null : message.authorConversationId;
    if (!(await this.#isAdmin(message.conversationId, authorId))) {
      return;
    }
    const index = firstImageIndex(message);
    if (index >= 0) {
      this.#map.set(message.conversationId, {
        messageId: message.id,
        attachmentIndex: index,
        sentAt: message.sentAt,
      });
    } else {
      this.#map.delete(message.conversationId);
    }
    this.#save();
    this.#onChange(this.all());
  }
}
