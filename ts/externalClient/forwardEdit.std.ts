// Copyright 2026 Signal Messenger, LLC
// SPDX-License-Identifier: AGPL-3.0-only

import type { SendFormattingType, SendMentionType } from './protocol.std.ts';
import { MENTION_PLACEHOLDER } from './protocol.std.ts';

export type EditedTextType = Readonly<{
  body: string;
  mentions: ReadonlyArray<SendMentionType>;
  formatting: ReadonlyArray<SendFormattingType>;
}>;

// Fork addition (decision F32): a forward's edited text for one chat.
// Mentions of the chat's members stay mentions. Anyone else's is left out
// (Mike, 2026-12-29, decision F83: "leaves their name out if they're not
// in that group"), with one space beside it so no double space is left,
// and the styles move to match. Undefined when a mention is not at a
// placeholder.
export function rewriteForChat(
  edit: EditedTextType,
  isMember: (conversationId: string) => boolean
): EditedTextType | undefined {
  const byStart = new Map(edit.mentions.map(m => [m.start, m]));
  if (edit.mentions.some(m => edit.body[m.start] !== MENTION_PLACEHOLDER)) {
    return undefined;
  }
  const mentions: Array<SendMentionType> = [];
  // shift[i]: how far original position i moved.
  const shift = new Array<number>(edit.body.length + 1).fill(0);
  let body = '';
  let moved = 0;
  for (let i = 0; i < edit.body.length; i += 1) {
    shift[i] = moved;
    const mention = byStart.get(i);
    if (!mention) {
      body += edit.body[i];
    } else if (isMember(mention.conversationId)) {
      mentions.push({ ...mention, start: i + moved });
      body += MENTION_PLACEHOLDER;
    } else {
      moved -= 1;
      const next = edit.body[i + 1];
      if (next === ' ' && (body === '' || /\s$/.test(body))) {
        i += 1;
        shift[i] = moved;
        moved -= 1;
      } else if (
        body.endsWith(' ') &&
        (next === undefined || /[\s.,!?;:]/.test(next))
      ) {
        body = body.slice(0, -1);
        moved -= 1;
        shift[i] = moved;
      }
    }
  }
  shift[edit.body.length] = moved;
  const formatting = edit.formatting
    .map(range => {
      const startAt = Math.min(range.start, edit.body.length);
      const endAt = Math.min(range.start + range.length, edit.body.length);
      const start = Math.max(0, startAt + (shift[startAt] ?? moved));
      return {
        ...range,
        start,
        length: endAt + (shift[endAt] ?? moved) - start,
      };
    })
    .filter(
      range => range.length > 0 && range.start + range.length <= body.length
    );
  return { body, mentions, formatting };
}
