// Copyright 2026 Signal Messenger, LLC
// SPDX-License-Identifier: AGPL-3.0-only

import { assert } from 'chai';

import { rewriteForChat } from '../../externalClient/forwardEdit.std.ts';

const P = '￼';

describe('externalClient/forwardEdit', () => {
  // "hi @Ann and @Bob!" with Bob bold through the "!".
  const edit = {
    body: `hi ${P} and ${P}!`,
    mentions: [
      { start: 3, conversationId: 'ann' },
      { start: 9, conversationId: 'bob' },
    ],
    formatting: [{ start: 9, length: 2, style: 'bold' as const }],
  };

  it('keeps mentions of members as they are', () => {
    const out = rewriteForChat(edit, () => true);
    assert.deepEqual(out, edit);
  });

  it('leaves out non-members and moves styles (F83)', () => {
    const out = rewriteForChat(edit, id => id === 'bob');
    assert.strictEqual(out?.body, `hi and ${P}!`);
    assert.deepEqual(out?.mentions, [{ start: 7, conversationId: 'bob' }]);
    assert.deepEqual(out?.formatting, [{ start: 7, length: 2, style: 'bold' }]);
  });

  it('leaves no double or trailing space', () => {
    const one = (body: string, start: number) =>
      rewriteForChat(
        { body, mentions: [{ start, conversationId: 'ann' }], formatting: [] },
        () => false
      )?.body;
    assert.strictEqual(one(`${P} look at this`, 0), 'look at this');
    assert.strictEqual(one(`look at this ${P}`, 13), 'look at this');
    assert.strictEqual(one(`thanks ${P}!`, 7), 'thanks!');
  });

  it('drops a style that only covered a left-out mention', () => {
    const out = rewriteForChat(
      {
        body: `${P}!`,
        mentions: [{ start: 0, conversationId: 'ann' }],
        formatting: [{ start: 0, length: 1, style: 'italic' }],
      },
      () => false
    );
    assert.strictEqual(out?.body, '!');
    assert.deepEqual(out?.formatting, []);
  });

  it('refuses a mention that is not at a placeholder', () => {
    assert.isUndefined(
      rewriteForChat(
        {
          body: 'hello',
          mentions: [{ start: 1, conversationId: 'ann' }],
          formatting: [],
        },
        () => true
      )
    );
  });
});
