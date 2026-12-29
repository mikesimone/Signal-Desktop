// Side chats (decision F82), Backchannel Android's format (MARKERS.md):
// a new Signal group made from one message of another group, whose first
// message quotes it and ends with a reference back and the marker:
//
//   Side chat from <group name>
//   <author's profile name>: "<message text, up to 300 characters>"
//   bc-side:group:<std base64 group id>:<sent ms>:<author ACI, lowercase>
//   U+2063 U+2063
//
// The group is named "<group name>: <first 4 words>" (or ": side chat"),
// capped at Signal's group name limit, with the original's timer.

export const SIDE_CHAT_MARKER = '\u2063\u2063';
const MAX_QUOTE = 300;
// Signal's group title limit, in characters as Signal counts graphemes.
const MAX_GROUP_NAME = 32;
const STRIP_MARKERS = /[\u2060-\u2064]+$/u;

function graphemes(text) {
  return [...new Intl.Segmenter().segment(text)].map(s => s.segment);
}

function cut(text, max, ellipsis = true) {
  const parts = graphemes(text);
  return parts.length <= max
    ? text
    : parts
        .slice(0, ellipsis ? max - 1 : max)
        .join('')
        .trimEnd() + (ellipsis ? '…' : '');
}

export function sideChatName(groupName, body) {
  const words = String(body ?? '')
    .replace(STRIP_MARKERS, '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 4)
    .join(' ');
  return cut(`${groupName}: ${words || 'side chat'}`, MAX_GROUP_NAME);
}

export function sideChatBody({
  groupName,
  author,
  text,
  groupKey,
  sentAt,
  aci,
}) {
  const quote = cut(
    String(text ?? '')
      .replace(STRIP_MARKERS, '')
      .replace(/\s+/g, ' ')
      .trim(),
    MAX_QUOTE
  );
  return (
    `Side chat from ${groupName}\n${author}: "${quote}"\n` +
    `bc-side:${groupKey}:${sentAt}:${aci ?? ''}${SIDE_CHAT_MARKER}`
  );
}

// "bc-side:group:<b64>:<ms>:<aci>" -> { groupKey, sentAt, aci } or null.
export function parseSideChatRef(ref) {
  const m = /^bc-side:(group:[A-Za-z0-9+/=]+):(\d+):([0-9a-f-]*)$/.exec(
    String(ref ?? '').trim()
  );
  return m ? { groupKey: m[1], sentAt: Number(m[2]), aci: m[3] || null } : null;
}

export class SideChats {
  #bridge;

  constructor(bridge) {
    this.#bridge = bridge;
  }

  async start({ conversationId, messageId, memberIds }) {
    const [{ message }, { conversation }] = await Promise.all([
      this.#bridge.call('messages.get', { messageId }),
      this.#bridge.call('conversations.get', { conversationId }),
    ]);
    if (
      message.conversationId !== conversationId ||
      conversation.type !== 'group'
    ) {
      throw Object.assign(new Error('Not a group message'), {
        code: 'INVALID_ARGUMENT',
      });
    }
    const ids = [conversationId, message.authorConversationId].filter(Boolean);
    const { keys, profileNames } = await this.#bridge.call(
      'conversations.getSyncKeys',
      { conversationIds: ids }
    );
    const groupKey = keys[conversationId];
    const authorKey = keys[message.authorConversationId] ?? '';
    const groupName = conversation.title;
    const created = await this.#bridge.call('groups.create', {
      name: sideChatName(groupName, message.body),
      memberIds,
      ...(conversation.disappearingSeconds
        ? { disappearingSeconds: conversation.disappearingSeconds }
        : {}),
    });
    const sideId = created.conversation.id;
    await this.#bridge.call('messages.sendText', {
      conversationId: sideId,
      body: sideChatBody({
        groupName,
        author:
          profileNames?.[message.authorConversationId] ??
          message.author?.title ??
          'Someone',
        text: message.body,
        groupKey,
        sentAt: message.sentAt,
        aci: authorKey.startsWith('aci:') ? authorKey.slice(4) : '',
      }),
    });
    return { conversation: created.conversation };
  }

  // Where "Go to original message" goes: the group, and the message if
  // it's still there.
  async original(ref) {
    const parsed = parseSideChatRef(ref);
    if (!parsed) {
      return null;
    }
    const { keys } = await this.#bridge.call('conversations.getSyncKeys', {});
    const conversationId = Object.keys(keys).find(
      id => keys[id] === parsed.groupKey
    );
    if (!conversationId) {
      return null;
    }
    const { messages } = await this.#bridge.call('messages.scan', {
      conversationId,
      sentAt: parsed.sentAt,
      limit: 10,
    });
    return { conversationId, messageId: messages[0]?.id ?? null };
  }
}
