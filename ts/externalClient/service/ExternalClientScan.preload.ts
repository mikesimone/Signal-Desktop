// Copyright 2026 Signal Messenger, LLC
// SPDX-License-Identifier: AGPL-3.0-only

import type { MessageAttributesType } from '../../model-types.std.ts';
import { DataReader } from '../../sql/Client.dom.ts';
import { isGroup, isMe } from '../../util/whatTypeOfConversation.dom.ts';
import type { ServiceResultType } from '../hostTypes.std.ts';
import { toMessageDTO } from '../messageDto.std.ts';
import type {
  MessageDTO,
  MessagesScanParamsType,
  MessagesScanResultType,
} from '../protocol.std.ts';
import { ErrorCode } from '../protocol.std.ts';
import {
  getDtoContext,
  getListedConversation,
  loadMessage,
  preferCached,
} from './serviceHelpers.preload.ts';

// Fork addition (decision F82): Backchannel's in-chat filter and side chat
// links, which Signal Desktop doesn't have. Walks one chat back from the
// newest message (or `cursor`) the way the timeline pages, keeping the
// messages that match: written by `authorId`, containing `text`, or the
// first one that arrived at or before `before` (Jump to date). `sentAt`
// finds one message by its sent time instead ("Go to original message").

// Rows read per query, and at most per call; the client pages on with
// `nextCursor`.
const SCAN_PAGE = 500;
const SCAN_MAX_ROWS = 20_000;

function arrivedAt(message: MessageAttributesType): number {
  return message.received_at_ms ?? message.sent_at ?? 0;
}

export async function scanMessages({
  conversationId,
  cursor,
  authorId,
  text,
  before,
  sentAt,
  limit = 50,
}: MessagesScanParamsType): Promise<ServiceResultType> {
  if (!window.ConversationController.isInitialFetchComplete()) {
    return { ok: false, code: ErrorCode.NotReady };
  }
  const model = getListedConversation(conversationId);
  if (!model) {
    return { ok: false, code: ErrorCode.NotFound };
  }

  let authorMatches: (message: MessageAttributesType) => boolean = () => true;
  if (authorId !== undefined) {
    const author = window.ConversationController.get(authorId);
    if (!author) {
      return { ok: false, code: ErrorCode.NotFound };
    }
    if (isMe(author.attributes)) {
      authorMatches = message => message.type === 'outgoing';
    } else {
      const serviceIds = new Set<string>(
        [author.getServiceId(), author.get('pni')].filter(
          (id): id is NonNullable<typeof id> => id != null
        )
      );
      authorMatches = message =>
        message.type === 'incoming' &&
        message.sourceServiceId != null &&
        serviceIds.has(message.sourceServiceId);
    }
  }
  const needle = text?.trim().toLocaleLowerCase();
  const matches = (message: MessageAttributesType) =>
    (message.type === 'incoming' || message.type === 'outgoing') &&
    authorMatches(message) &&
    (!needle || (message.body ?? '').toLocaleLowerCase().includes(needle));

  const context = getDtoContext();
  const toDtos = (rows: ReadonlyArray<MessageAttributesType>) =>
    rows
      .map(row => toMessageDTO(preferCached(row), context))
      .filter((dto): dto is MessageDTO => dto != null);

  if (sentAt !== undefined) {
    const rows = (await DataReader.getMessagesBySentAt(sentAt)).filter(
      row => row.conversationId === conversationId && matches(row)
    );
    const value: MessagesScanResultType = {
      messages: toDtos(rows.slice(0, limit)),
      nextCursor: null,
    };
    return { ok: true, value };
  }

  let anchor: MessageAttributesType | undefined;
  if (cursor !== undefined) {
    anchor = await loadMessage(cursor);
    if (!anchor || anchor.conversationId !== conversationId) {
      return { ok: false, code: ErrorCode.InvalidArgument };
    }
  }

  // Newest first.
  const found = new Array<MessageAttributesType>();
  let read = 0;
  let done = false;
  while (found.length < limit && read < SCAN_MAX_ROWS) {
    // eslint-disable-next-line no-await-in-loop
    const page = await DataReader.getOlderMessagesByConversation({
      conversationId,
      includeStoryReplies: !isGroup(model.attributes),
      limit: SCAN_PAGE,
      messageId: anchor?.id,
      receivedAt: anchor?.received_at,
      sentAt: anchor?.sent_at,
      storyId: undefined,
    });
    read += page.length;
    for (const row of [...page].reverse()) {
      anchor = row;
      if (before !== undefined && arrivedAt(row) > before) {
        continue;
      }
      if (matches(row)) {
        found.push(row);
        if (found.length >= limit) {
          break;
        }
      }
    }
    if (page.length < SCAN_PAGE) {
      done = found.length < limit;
      break;
    }
  }

  const value: MessagesScanResultType = {
    messages: toDtos(found),
    nextCursor: done || !anchor ? null : anchor.id,
  };
  return { ok: true, value };
}
