// Copyright 2026 Signal Messenger, LLC
// SPDX-License-Identifier: AGPL-3.0-only

import { z } from 'zod';
import { hasAtMostGraphemes } from '../util/grapheme.std.ts';

// Wire protocol for local external clients. See
// docs/external-client-architecture.md. Everything in this file is part of
// the public, versioned contract: change it only additively within a version.

export const PROTOCOL_NAME = 'signal-external-client';
const SUPPORTED_PROTOCOL_VERSIONS: ReadonlyArray<number> = [1];

export const LIMITS = {
  maxFrameBytes: 1024 * 1024,
  maxConnections: 8,
  maxRequestIdLength: 64,
  maxMethodLength: 64,
  maxClientNameLength: 64,
  maxClientVersionLength: 32,
  maxOfferedVersions: 8,
  maxOutstandingRequests: 16,
  handshakeTimeoutMs: 10_000,
  maxConversationPage: 500,
  defaultConversationPage: 100,
  maxMessagePage: 100,
  // Fork addition: Signal's own search returns at most 500.
  maxSearchResults: 500,
  defaultMessagePage: 50,
  // Events stop (with `events.dropped`) once this many bytes are waiting to
  // be written to a client.
  maxEventBacklogBytes: 1024 * 1024,
} as const;
export type LimitsType = { readonly [K in keyof typeof LIMITS]: number };

// The capability vocabulary. A client must be granted a capability before
// any method requiring it will run.
export const Capability = {
  ConversationsRead: 'conversations.read',
  MessagesRead: 'messages.read',
  MessagesSend: 'messages.send',
  MessagesReact: 'messages.react',
  MessagesMarkRead: 'messages.markRead',
  AttachmentsRead: 'attachments.read',
  TypingRead: 'typing.read',
  TypingSend: 'typing.send',
  ContactsRead: 'contacts.read',
  ProfileRead: 'profile.read',
  // Let the app show Signal's message notifications instead of Signal.
  NotificationsManage: 'notifications.manage',
  // Fork addition: read and change Signal's settings, as its Settings page.
  SettingsManage: 'settings.manage',
  // Fork addition: pin, archive, mute, block, accept and delete chats, and
  // set their disappearing timer, as Signal's chat menus do.
  ConversationsManage: 'conversations.manage',
  // Fork addition: start new chats (find people by username or phone number)
  // and create groups, as Signal's compose button does.
  ConversationsCreate: 'conversations.create',
  // Fork addition: change groups (name, photo, description, members,
  // admins, group link, permissions) and leave them, as Signal's group
  // details page does.
  GroupsManage: 'groups.manage',
  // Fork addition: accept changed safety numbers when you choose "Send
  // anyway", as Signal's "Safety number changed" dialog does.
  IdentityManage: 'identity.manage',
} as const;
export type CapabilityType = (typeof Capability)[keyof typeof Capability];
export const ALL_CAPABILITIES: ReadonlyArray<CapabilityType> =
  Object.values(Capability);

// Capabilities this build can actually serve. `hello` advertises these, and
// clients may only request these.
export const IMPLEMENTED_CAPABILITIES: ReadonlyArray<CapabilityType> = [
  Capability.ConversationsRead,
  Capability.MessagesRead,
  Capability.MessagesSend,
  Capability.MessagesMarkRead,
  Capability.MessagesReact,
  Capability.AttachmentsRead,
  Capability.NotificationsManage,
  Capability.SettingsManage,
  Capability.TypingRead,
  Capability.TypingSend,
  Capability.ConversationsManage,
  Capability.ContactsRead,
  Capability.ConversationsCreate,
  Capability.GroupsManage,
  Capability.IdentityManage,
];

export const ErrorCode = {
  InvalidRequest: 'INVALID_REQUEST',
  UnsupportedVersion: 'UNSUPPORTED_VERSION',
  UnsupportedMethod: 'UNSUPPORTED_METHOD',
  UnsupportedCapability: 'UNSUPPORTED_CAPABILITY',
  NotAuthorized: 'NOT_AUTHORIZED',
  PermissionDenied: 'PERMISSION_DENIED',
  NotFound: 'NOT_FOUND',
  InvalidArgument: 'INVALID_ARGUMENT',
  NotReady: 'NOT_READY',
  PreconditionFailed: 'PRECONDITION_FAILED',
  RateLimited: 'RATE_LIMITED',
  InternalError: 'INTERNAL_ERROR',
} as const;
export type ErrorCodeType = (typeof ErrorCode)[keyof typeof ErrorCode];

// Fixed, human-readable text for errors returned by data methods. The text
// depends only on the code, so it can never carry internal detail.
export const ERROR_MESSAGES: Readonly<Record<ErrorCodeType, string>> = {
  INVALID_REQUEST: 'Invalid request',
  UNSUPPORTED_VERSION: 'Unsupported protocol version',
  UNSUPPORTED_METHOD: 'Unsupported method',
  UNSUPPORTED_CAPABILITY: 'Unsupported capability',
  NOT_AUTHORIZED: 'Not authorized',
  PERMISSION_DENIED: 'Permission denied',
  NOT_FOUND: 'Not found',
  INVALID_ARGUMENT: 'Invalid argument',
  NOT_READY: 'Signal is not ready',
  PRECONDITION_FAILED: 'Precondition failed',
  RATE_LIMITED: 'Rate limited',
  INTERNAL_ERROR: 'Internal error',
};

export const Method = {
  Hello: 'session.hello',
  Authenticate: 'session.authenticate',
  RequestAuthorization: 'authorization.request',
  GetStatus: 'session.getStatus',
  Disconnect: 'session.disconnect',
  ConversationsList: 'conversations.list',
  ConversationsGet: 'conversations.get',
  MessagesList: 'messages.list',
  MessagesGet: 'messages.get',
  EventsSubscribe: 'events.subscribe',
  EventsUnsubscribe: 'events.unsubscribe',
  MessagesSendText: 'messages.sendText',
  MessagesMarkRead: 'messages.markRead',
  NotificationsSetHandled: 'notifications.setHandled',
  // Fork additions (not in the upstream proposal).
  ConversationsGetAvatar: 'conversations.getAvatar',
  MessagesReact: 'messages.react',
  ReactionsGetPreferred: 'reactions.getPreferred',
  AttachmentsGetThumbnail: 'attachments.getThumbnail',
  AttachmentsRead: 'attachments.read',
  AttachmentsDownload: 'attachments.download',
  MessagesEdit: 'messages.edit',
  MessagesDelete: 'messages.delete',
  MessagesKeep: 'messages.keep',
  AttachmentsUploadBegin: 'attachments.uploadBegin',
  AttachmentsUploadChunk: 'attachments.uploadChunk',
  MessagesForward: 'messages.forward',
  EmojiGetCatalog: 'emoji.getCatalog',
  EmojiMarkUsed: 'emoji.markUsed',
  PollsVote: 'polls.vote',
  PollsEnd: 'polls.end',
  PollsSend: 'polls.send',
  ConversationsGetMembers: 'conversations.getMembers',
  StickersGetPacks: 'stickers.getPacks',
  StickersGetImage: 'stickers.getImage',
  // Fork addition (decision F61): Signal 8.36's favorite stickers.
  StickersSetFavorite: 'stickers.setFavorite',
  StickersGetManager: 'stickers.getManager',
  StickersUpdatePack: 'stickers.updatePack',
  MessagesSendSticker: 'messages.sendSticker',
  MessagesSendContact: 'messages.sendContact',
  SettingsGet: 'settings.get',
  SettingsSet: 'settings.set',
  ProfileGet: 'profile.get',
  ProfileSet: 'profile.set',
  ProfileSetAvatar: 'profile.setAvatar',
  ConversationsSetTyping: 'conversations.setTyping',
  ConversationsUpdate: 'conversations.update',
  ConversationsGetDetails: 'conversations.getDetails',
  ConversationsGetSyncKeys: 'conversations.getSyncKeys',
  MessagesSearch: 'messages.search',
  ContactsList: 'contacts.list',
  ConversationsFind: 'conversations.find',
  ConversationsOpen: 'conversations.open',
  GroupsCreate: 'groups.create',
  GroupsUpdate: 'groups.update',
  MessagesLocateQuote: 'messages.locateQuote',
  LinkPreviewsFetch: 'linkPreviews.fetch',
  MediaList: 'media.list',
  ChatFoldersList: 'chatFolders.list',
  SafetyNumbersChanged: 'safetyNumbers.changed',
  SafetyNumbersAccept: 'safetyNumbers.accept',
  SafetyNumbersGet: 'safetyNumbers.get',
  MessagesScan: 'messages.scan',
  SafetyNumbersSetVerified: 'safetyNumbers.setVerified',
  ContactsSync: 'contacts.sync',
  MessagesGetEditHistory: 'messages.getEditHistory',
  MessagesGetDetails: 'messages.getDetails',
  GifsSearch: 'gifs.search',
  GifsRead: 'gifs.read',
} as const;
export type MethodType = (typeof Method)[keyof typeof Method];

// Methods served by the renderer, and the capability each one requires.
export const SERVICE_METHOD_CAPABILITIES = {
  [Method.ConversationsList]: Capability.ConversationsRead,
  [Method.ConversationsGet]: Capability.ConversationsRead,
  [Method.MessagesList]: Capability.MessagesRead,
  [Method.MessagesGet]: Capability.MessagesRead,
  [Method.MessagesSendText]: Capability.MessagesSend,
  [Method.MessagesMarkRead]: Capability.MessagesMarkRead,
  [Method.ConversationsGetAvatar]: Capability.ConversationsRead,
  [Method.MessagesReact]: Capability.MessagesReact,
  [Method.ReactionsGetPreferred]: Capability.MessagesReact,
  [Method.AttachmentsGetThumbnail]: Capability.AttachmentsRead,
  [Method.AttachmentsRead]: Capability.AttachmentsRead,
  [Method.AttachmentsDownload]: Capability.AttachmentsRead,
  [Method.MessagesEdit]: Capability.MessagesSend,
  [Method.MessagesDelete]: Capability.MessagesSend,
  [Method.MessagesKeep]: Capability.MessagesSend,
  [Method.AttachmentsUploadBegin]: Capability.MessagesSend,
  [Method.AttachmentsUploadChunk]: Capability.MessagesSend,
  [Method.MessagesForward]: Capability.MessagesSend,
  [Method.EmojiGetCatalog]: Capability.MessagesReact,
  [Method.EmojiMarkUsed]: Capability.MessagesReact,
  [Method.PollsVote]: Capability.MessagesSend,
  [Method.PollsEnd]: Capability.MessagesSend,
  [Method.PollsSend]: Capability.MessagesSend,
  [Method.ConversationsGetMembers]: Capability.ConversationsRead,
  [Method.StickersGetPacks]: Capability.MessagesSend,
  [Method.StickersGetImage]: Capability.MessagesSend,
  [Method.StickersSetFavorite]: Capability.MessagesSend,
  [Method.StickersGetManager]: Capability.MessagesSend,
  [Method.StickersUpdatePack]: Capability.MessagesSend,
  [Method.MessagesSendSticker]: Capability.MessagesSend,
  [Method.MessagesSendContact]: Capability.MessagesSend,
  [Method.SettingsGet]: Capability.SettingsManage,
  [Method.SettingsSet]: Capability.SettingsManage,
  [Method.ProfileGet]: Capability.SettingsManage,
  [Method.ProfileSet]: Capability.SettingsManage,
  [Method.ProfileSetAvatar]: Capability.SettingsManage,
  [Method.ConversationsSetTyping]: Capability.TypingSend,
  [Method.ConversationsUpdate]: Capability.ConversationsManage,
  [Method.ConversationsGetDetails]: Capability.ContactsRead,
  [Method.ConversationsGetSyncKeys]: Capability.ContactsRead,
  [Method.MessagesSearch]: Capability.MessagesRead,
  [Method.ContactsList]: Capability.ContactsRead,
  [Method.ConversationsFind]: Capability.ConversationsCreate,
  [Method.ConversationsOpen]: Capability.ConversationsCreate,
  [Method.GroupsCreate]: Capability.ConversationsCreate,
  [Method.GroupsUpdate]: Capability.GroupsManage,
  [Method.MessagesLocateQuote]: Capability.MessagesRead,
  // Part of writing a message, as in Signal's composer.
  [Method.LinkPreviewsFetch]: Capability.MessagesSend,
  [Method.MediaList]: Capability.MessagesRead,
  // Part of the chat list.
  [Method.ChatFoldersList]: Capability.ConversationsRead,
  // Who stops a send with UNTRUSTED_IDENTITY (decision F35).
  [Method.SafetyNumbersChanged]: Capability.ConversationsRead,
  [Method.SafetyNumbersAccept]: Capability.IdentityManage,
  [Method.SafetyNumbersGet]: Capability.ConversationsRead,
  [Method.MessagesScan]: Capability.MessagesRead,
  [Method.SafetyNumbersSetVerified]: Capability.IdentityManage,
  [Method.ContactsSync]: Capability.SettingsManage,
  [Method.MessagesGetEditHistory]: Capability.MessagesRead,
  [Method.MessagesGetDetails]: Capability.MessagesRead,
  // Part of sending, as Signal's GIF picker is part of its composer.
  [Method.GifsSearch]: Capability.MessagesSend,
  [Method.GifsRead]: Capability.MessagesSend,
} as const satisfies Partial<Record<MethodType, CapabilityType>>;
export type ServiceMethodType = keyof typeof SERVICE_METHOD_CAPABILITIES;

export function isServiceMethod(method: string): method is ServiceMethodType {
  return Object.hasOwn(SERVICE_METHOD_CAPABILITIES, method);
}

// Live updates. A client subscribes to topics, then takes a snapshot with the
// list methods, then applies events as idempotent upserts and removals.
export const EventTopic = {
  Conversations: 'conversations',
  Messages: 'messages',
  // Fork addition: who is typing (typing.changed).
  Typing: 'typing',
} as const;
export type EventTopicType = (typeof EventTopic)[keyof typeof EventTopic];
export const ALL_EVENT_TOPICS: ReadonlyArray<EventTopicType> =
  Object.values(EventTopic);

export const EVENT_TOPIC_CAPABILITIES = {
  [EventTopic.Conversations]: Capability.ConversationsRead,
  [EventTopic.Messages]: Capability.MessagesRead,
  [EventTopic.Typing]: Capability.TypingRead,
} as const satisfies Record<EventTopicType, CapabilityType>;

export const EventName = {
  // data: ConversationDTO. Also sent when a conversation becomes listed.
  ConversationUpdated: 'conversation.updated',
  // data: { conversationId }. Also sent when a conversation stops being
  // listed (deleted, blocked into a request, and so on).
  ConversationRemoved: 'conversation.removed',
  // data: MessageDTO
  MessageAdded: 'message.added',
  // data: MessageDTO
  MessageUpdated: 'message.updated',
  // data: { messageId, conversationId }
  MessageRemoved: 'message.removed',
  // data: TypingChangedDTO. Fork addition: sent when the people typing in a
  // listed conversation change; an empty list means nobody is.
  TypingChanged: 'typing.changed',
  // data: {}. Signal stopped delivering events to this session, which is
  // now unsubscribed from every topic. Subscribe again and take a new
  // snapshot.
  EventsDropped: 'events.dropped',
} as const;
export type EventNameType = (typeof EventName)[keyof typeof EventName];

// Events Signal broadcasts, and the topic each one belongs to.
export const EVENT_TOPICS = {
  [EventName.ConversationUpdated]: EventTopic.Conversations,
  [EventName.ConversationRemoved]: EventTopic.Conversations,
  [EventName.MessageAdded]: EventTopic.Messages,
  [EventName.MessageUpdated]: EventTopic.Messages,
  [EventName.MessageRemoved]: EventTopic.Messages,
  [EventName.TypingChanged]: EventTopic.Typing,
} as const satisfies Partial<Record<EventNameType, EventTopicType>>;
export type BroadcastEventNameType = keyof typeof EVENT_TOPICS;

// Pushed to the client without being asked for. `seq` starts at 1 and grows
// by one for every event on this session, so a client can tell events from
// responses (which always carry `id`) and spot gaps.
export type EventFrameType = Readonly<{
  event: EventNameType;
  seq: number;
  data: unknown;
}>;

export const SessionStatus = {
  Ready: 'ready',
  Starting: 'starting',
  Unlinked: 'unlinked',
  Unavailable: 'unavailable',
} as const;
export type SessionStatusType =
  (typeof SessionStatus)[keyof typeof SessionStatus];

const requestIdSchema = z
  .string()
  .min(1)
  .max(LIMITS.maxRequestIdLength)
  .regex(/^[A-Za-z0-9._:-]+$/);

// Unpadded base64url. 32 bytes encode to 43 characters, a 64-byte Ed25519
// signature to 86.
const base64UrlSchema = (bytes: number) =>
  z
    .string()
    .length(Math.ceil((bytes * 4) / 3))
    .regex(/^[A-Za-z0-9_-]+$/);
export const keySchema = base64UrlSchema(32);
const nonceSchema = base64UrlSchema(32);
const signatureSchema = base64UrlSchema(64);

// Every inbound message is a request. Params are validated per method after
// the envelope is accepted.
export const requestEnvelopeSchema = z
  .object({
    id: requestIdSchema,
    method: z.string().min(1).max(LIMITS.maxMethodLength),
    params: z.unknown().optional(),
  })
  .strict();
export type RequestEnvelopeType = z.infer<typeof requestEnvelopeSchema>;

export const helloParamsSchema = z
  .object({
    protocol: z.literal(PROTOCOL_NAME),
    versions: z
      .array(z.number().int().min(1).max(1000))
      .min(1)
      .max(LIMITS.maxOfferedVersions),
    client: z
      .object({
        name: z.string().min(1).max(LIMITS.maxClientNameLength),
        version: z.string().min(1).max(LIMITS.maxClientVersionLength),
      })
      .strict(),
    // Random bytes chosen by the client. Signal signs them, so a process
    // squatting on the endpoint cannot replay an old handshake.
    clientNonce: nonceSchema,
  })
  .strict();
export type HelloParamsType = z.infer<typeof helloParamsSchema>;

export type HelloResultType = Readonly<{
  protocol: typeof PROTOCOL_NAME;
  protocolVersion: number;
  signalVersion: string;
  sessionId: string;
  capabilities: ReadonlyArray<CapabilityType>;
  features: Readonly<{
    'authentication.required': boolean;
    'calling.available': boolean;
  }>;
  // Sign this to authenticate (see auth.node.ts for the exact transcript).
  challenge: string;
  server: Readonly<{
    publicKey: string;
    signature: string;
  }>;
}>;

export const authenticateParamsSchema = z
  .object({
    publicKey: keySchema,
    signature: signatureSchema,
  })
  .strict();

const capabilitySchema = z.enum(
  ALL_CAPABILITIES as [CapabilityType, ...Array<CapabilityType>]
);

export const requestAuthorizationParamsSchema = z
  .object({
    publicKey: keySchema,
    signature: signatureSchema,
    // Shown to the user, so no control, format or bidi-override characters.
    displayName: z
      .string()
      .min(1)
      .max(LIMITS.maxClientNameLength)
      .regex(/^[^\p{C}]+$/u),
    capabilities: z.array(capabilitySchema).min(1).max(ALL_CAPABILITIES.length),
  })
  .strict();

export type AuthorizationResultType = Readonly<{
  capabilities: ReadonlyArray<CapabilityType>;
}>;

const conversationIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9-]+$/);

export const conversationsListParamsSchema = z
  .object({
    limit: z.number().int().min(1).max(LIMITS.maxConversationPage).optional(),
    cursor: z
      .string()
      .max(16)
      .regex(/^[0-9]+$/)
      .optional(),
  })
  .strict();

export const conversationsGetParamsSchema = z
  .object({
    conversationId: conversationIdSchema,
  })
  .strict();

// Signal message ids are UUIDs; accept the same conservative shape as
// conversation ids.
const messageIdSchema = conversationIdSchema;

export const messagesListParamsSchema = z
  .object({
    conversationId: conversationIdSchema,
    limit: z.number().int().min(1).max(LIMITS.maxMessagePage).optional(),
    // Opaque to clients: pass back `nextCursor` to page further back.
    cursor: messageIdSchema.optional(),
    // Fork addition (decision F17): page forward from `cursor` instead,
    // to fill in after jumping to a search result. Needs a cursor, which
    // may also be a message id from messages.search.
    newer: z.boolean().optional(),
  })
  .strict()
  .refine(params => !params.newer || params.cursor !== undefined);

export const messagesGetParamsSchema = z
  .object({
    messageId: messageIdSchema,
  })
  .strict();

// Fork addition (decision F39): what Signal's "Edited" opens.
export const messagesGetEditHistoryParamsSchema = z
  .object({ messageId: messageIdSchema })
  .strict();
export type MessagesGetEditHistoryParamsType = z.infer<
  typeof messagesGetEditHistoryParamsSchema
>;
export type EditVersionDTO = Readonly<{
  sentAt: number;
  body: string;
  mentions: ReadonlyArray<MentionDTO>;
  formatting: ReadonlyArray<FormattingDTO>;
  attachmentCount: number;
}>;
export type MessagesGetEditHistoryResultType = Readonly<{
  versions: ReadonlyArray<EditVersionDTO>;
}>;

// Fork addition (decision F67): Signal's message "Info": when it was sent
// and received, and each recipient's delivery state.
export const messagesGetDetailsParamsSchema = z
  .object({ messageId: messageIdSchema })
  .strict();
export type MessagesGetDetailsParamsType = z.infer<
  typeof messagesGetDetailsParamsSchema
>;
export type MessageRecipientStatusType =
  | 'pending'
  | 'sent'
  | 'delivered'
  | 'read'
  | 'viewed'
  | 'failed'
  | 'skipped';
export type MessageRecipientDTO = Readonly<{
  conversationId: string;
  title: string | null;
  status: MessageRecipientStatusType;
  updatedAt: number | null;
}>;
export type MessagesGetDetailsResultType = Readonly<{
  direction: 'incoming' | 'outgoing';
  sentAt: number;
  receivedAt: number | null;
  recipients: ReadonlyArray<MessageRecipientDTO>;
}>;

// Fork addition (decision F23): where the message a reply quotes is. In
// this chat as Signal finds it, or, for "Reply privately", in a group the
// quoted person and the user are both in.
export const messagesLocateQuoteParamsSchema = messagesGetParamsSchema;
export type MessagesLocateQuoteParamsType = z.infer<
  typeof messagesLocateQuoteParamsSchema
>;
export type MessagesLocateQuoteResultType = Readonly<{
  conversationId: string;
  messageId: string;
}>;

const eventTopicSchema = z.enum(
  ALL_EVENT_TOPICS as [EventTopicType, ...Array<EventTopicType>]
);

export const eventsSubscribeParamsSchema = z
  .object({
    topics: z.array(eventTopicSchema).min(1).max(ALL_EVENT_TOPICS.length),
  })
  .strict();

export const eventsUnsubscribeParamsSchema = z
  .object({
    // Omit to unsubscribe from everything.
    topics: z
      .array(eventTopicSchema)
      .min(1)
      .max(ALL_EVENT_TOPICS.length)
      .optional(),
  })
  .strict();

export type EventsResultType = Readonly<{
  // Every topic this session is now subscribed to.
  topics: ReadonlyArray<EventTopicType>;
}>;

// Signal's own composer limit (shouldShowInvalidMessageToast).
const MAX_SEND_BODY_LENGTH = 64 * 1024;
export const MAX_LINK_PREVIEW_URL_LENGTH = 2048;
// As many as Signal's composer takes.
export const MAX_SEND_ATTACHMENTS = 32;

// Fork addition: an @mention, as Signal's composer sends one. The body
// holds U+FFFC (the object replacement character) at `start`; Signal
// replaces it with the member's name for everyone, and notifies them.
export const MENTION_PLACEHOLDER = '\uFFFC';
export const MAX_MENTIONS = 100;
const mentionsSchema = z
  .array(
    z
      .object({
        start: z.number().int().min(0).max(MAX_SEND_BODY_LENGTH),
        conversationId: conversationIdSchema,
      })
      .strict()
  )
  .max(MAX_MENTIONS);
export type SendMentionType = z.infer<typeof mentionsSchema>[number];

// Fork addition: text styles, as Signal's composer formatting menu sets them
// (the same names messages carry in `formatting`).
export const MAX_FORMATTING_RANGES = 1000;
const formattingSchema = z
  .array(
    z
      .object({
        start: z.number().int().min(0).max(MAX_SEND_BODY_LENGTH),
        length: z.number().int().min(1).max(MAX_SEND_BODY_LENGTH),
        style: z.enum([
          'bold',
          'italic',
          'strikethrough',
          'monospace',
          'spoiler',
        ]),
      })
      .strict()
  )
  .max(MAX_FORMATTING_RANGES);
export type SendFormattingType = z.infer<typeof formattingSchema>[number];

export const messagesSendTextParamsSchema = z
  .object({
    conversationId: conversationIdSchema,
    body: z.string().max(MAX_SEND_BODY_LENGTH),
    // Fork addition: mentions of group members, and text styles.
    mentions: mentionsSchema.optional(),
    formatting: formattingSchema.optional(),
    // Reply to this message (it must be in the same conversation), quoting
    // it as Signal's own reply does.
    quoteMessageId: messageIdSchema.optional(),
    // Fork addition: attach the link preview linkPreviews.fetch showed for
    // this link, as Signal's composer does. Ignored when the link is no
    // longer in the body or previews are off.
    linkPreviewUrl: z.string().max(MAX_LINK_PREVIEW_URL_LENGTH).optional(),
    // Fork addition: finished uploads (attachments.uploadBegin) to send as
    // the message's attachments; the body is then their caption and may be
    // empty.
    attachmentUploadIds: z
      .array(z.string().uuid())
      .min(1)
      .max(MAX_SEND_ATTACHMENTS)
      .optional(),
  })
  .strict()
  .refine(params => params.body !== '' || params.attachmentUploadIds, {
    message: 'body or attachments required',
  });
export type MessagesSendTextParamsType = z.infer<
  typeof messagesSendTextParamsSchema
>;

// Fork addition: the link preview Signal's composer would show for this
// text (its first link that may be previewed, skipping `exclude`), fetched
// by Signal itself. Null when there is none, or link previews are off in
// Signal's settings. Send it with messages.sendText `linkPreviewUrl`.
export const linkPreviewsFetchParamsSchema = z
  .object({
    text: z.string().max(MAX_SEND_BODY_LENGTH),
    exclude: z
      .array(z.string().max(MAX_LINK_PREVIEW_URL_LENGTH))
      .max(20)
      .optional(),
  })
  .strict();
export type LinkPreviewsFetchParamsType = z.infer<
  typeof linkPreviewsFetchParamsSchema
>;
export type ComposerLinkPreviewDTO = Readonly<{
  url: string;
  title: string | null;
  description: string | null;
  domain: string | null;
  // Milliseconds since the epoch, when the page states one.
  date: number | null;
  // A small rendering of the preview image.
  image: Readonly<{
    contentType: 'image/webp' | 'image/png';
    width: number;
    height: number;
    data: string;
  }> | null;
}>;
export type LinkPreviewsFetchResultType = Readonly<{
  preview: ComposerLinkPreviewDTO | null;
}>;

export type MessagesSendTextResultType = Readonly<{
  // The new message; it also arrives as `message.added`.
  message: MessageDTO;
}>;

export const messagesMarkReadParamsSchema = z
  .object({
    conversationId: conversationIdSchema,
    // Everything up to and including this message is marked read, exactly as
    // if the user had scrolled to it in Signal.
    upToMessageId: messageIdSchema,
  })
  .strict();
export type MessagesMarkReadParamsType = z.infer<
  typeof messagesMarkReadParamsSchema
>;

export const conversationsGetAvatarParamsSchema = z
  .object({
    conversationId: conversationIdSchema,
  })
  .strict();
export type ConversationsGetAvatarParamsType = z.infer<
  typeof conversationsGetAvatarParamsSchema
>;

// Fork addition: the members a group's @mention list offers, as Signal's
// composer lists them (sorted by name, without us). No phone numbers or
// service ids; photos come from conversations.getAvatar.
export const conversationsGetMembersParamsSchema = z
  .object({
    conversationId: conversationIdSchema,
  })
  .strict();
export type ConversationsGetMembersParamsType = z.infer<
  typeof conversationsGetMembersParamsSchema
>;

export type GroupMemberDTO = Readonly<{
  conversationId: string;
  author: AuthorDTO;
}>;

export type ConversationsGetMembersResultType = Readonly<{
  members: ReadonlyArray<GroupMemberDTO>;
}>;

// Avatars are decoded inside Signal and re-encoded at this size, so no
// file, path or key crosses the bridge, and frames stay small.
export const AVATAR_SIZE_PX = 128;

export type ConversationsGetAvatarResultType = Readonly<{
  // Matches the conversation's or author's `avatarVersion`.
  avatarVersion: string;
  contentType: 'image/webp' | 'image/png';
  // Base64 (standard alphabet, padded).
  data: string;
}>;

export const messagesReactParamsSchema = z
  .object({
    messageId: messageIdSchema,
    // One emoji, as Signal's reaction picker sends it.
    emoji: z.string().min(1).max(32),
    // True removes this emoji, if it is the user's current reaction.
    remove: z.boolean().optional(),
  })
  .strict();
export type MessagesReactParamsType = z.infer<typeof messagesReactParamsSchema>;

export const reactionsGetPreferredParamsSchema = z.object({}).strict();

export type ReactionsGetPreferredResultType = Readonly<{
  // The user's quick-reaction bar, in order, with their skin tone applied.
  emoji: ReadonlyArray<string>;
  // Fork addition: Signal's recently used emoji, newest first, likewise.
  recent: ReadonlyArray<string>;
}>;

// Fork addition: every emoji Signal's picker offers, by category, with the
// user's skin tone applied, for a full picker after the quick-reaction bar.
export const emojiGetCatalogParamsSchema = z.object({}).strict();

export type EmojiCatalogCategoryDTO = Readonly<{
  // Signal's category id, e.g. SMILIES_AND_PEOPLE.
  id: string;
  // [emoji, short name], in Signal's order.
  emoji: ReadonlyArray<readonly [string, string]>;
}>;

// Fork addition: what Signal's picker does when the user picks an emoji
// for the composer: it moves to the front of the recently used list.
export const emojiMarkUsedParamsSchema = z
  .object({ emoji: z.string().min(1).max(64) })
  .strict();
export type EmojiMarkUsedParamsType = z.infer<typeof emojiMarkUsedParamsSchema>;

export type EmojiGetCatalogResultType = Readonly<{
  categories: ReadonlyArray<EmojiCatalogCategoryDTO>;
}>;

// Fork addition: attachment content. `index` is the position in the
// message's `attachments`; `sticker: true` names the message's sticker
// instead. Content of view-once, deleted and erased messages never crosses.
export const MAX_THUMBNAIL_WIDTH_PX = 1600;

const attachmentTargetShape = {
  messageId: messageIdSchema,
  index: z.number().int().min(0).max(63).optional(),
  sticker: z.literal(true).optional(),
  // A link preview's image, by its position in `previews`.
  preview: z.number().int().min(0).max(15).optional(),
  // The thumbnail in the message's quote (quote.attachment.hasThumbnail).
  quote: z.literal(true).optional(),
  // The photo on the message's contact card (contact.hasAvatar).
  contact: z.literal(true).optional(),
};

export const attachmentsGetThumbnailParamsSchema = z
  .object({
    ...attachmentTargetShape,
    // The width the client will draw it at, in device pixels; the preview
    // is made that wide (never wider than the image), so text stays sharp.
    // Without it, the longer side is THUMBNAIL_SIZE_PX.
    width: z.number().int().min(32).max(MAX_THUMBNAIL_WIDTH_PX).optional(),
  })
  .strict();
export type AttachmentsGetThumbnailParamsType = z.infer<
  typeof attachmentsGetThumbnailParamsSchema
>;

export const THUMBNAIL_SIZE_PX = 640;

export type AttachmentsGetThumbnailResultType = Readonly<{
  contentType: 'image/webp' | 'image/png';
  width: number;
  height: number;
  data: string;
}>;

// Base64 grows content by a third; this keeps a chunk well inside a frame.
export const MAX_ATTACHMENT_CHUNK_BYTES = 512 * 1024;

export const attachmentsReadParamsSchema = z
  .object({
    ...attachmentTargetShape,
    offset: z.number().int().min(0),
    length: z.number().int().min(1).max(MAX_ATTACHMENT_CHUNK_BYTES),
  })
  .strict();
export type AttachmentsReadParamsType = z.infer<
  typeof attachmentsReadParamsSchema
>;

export type AttachmentsReadResultType = Readonly<{
  contentType: string;
  // Total size of the decrypted content.
  size: number;
  offset: number;
  // Base64; shorter than asked for at the end.
  data: string;
}>;

// Fork addition (decision F54): Signal's GIF picker. Giphy's trending GIFs
// (no query) or a search, fetched through Signal's proxy as Signal does, so
// Giphy never sees the client's address.
export const GIFS_PAGE_SIZE = 30;
export const gifsSearchParamsSchema = z
  .object({
    query: z.string().max(200).optional(),
    offset: z.number().int().min(0).max(5000).optional(),
  })
  .strict();
export type GifsSearchParamsType = z.infer<typeof gifsSearchParamsSchema>;
export type GifMediaDTO = Readonly<{
  url: string;
  width: number;
  height: number;
}>;
export type GifDTO = Readonly<{
  id: string;
  title: string;
  description: string;
  // A small looping MP4 for the picker.
  preview: GifMediaDTO;
  // The MP4 to send.
  original: GifMediaDTO;
}>;
export type GifsSearchResultType = Readonly<{
  gifs: ReadonlyArray<GifDTO>;
  // Pass as offset for the next page; null at the end.
  next: number | null;
}>;

// Reads a GIF's MP4 (a url from gifs.search) through Signal's proxy, in
// chunks like attachments.read.
export const gifsReadParamsSchema = z
  .object({
    url: z.string().url().max(2048),
    offset: z.number().int().min(0),
    length: z.number().int().min(1).max(MAX_ATTACHMENT_CHUNK_BYTES),
  })
  .strict();
export type GifsReadParamsType = z.infer<typeof gifsReadParamsSchema>;

export const attachmentsDownloadParamsSchema = z
  .object({ messageId: messageIdSchema })
  .strict();
export type AttachmentsDownloadParamsType = z.infer<
  typeof attachmentsDownloadParamsSchema
>;

// Fork additions: edit and delete, as Signal's message menu does them.
export const messagesEditParamsSchema = z
  .object({
    messageId: messageIdSchema,
    body: z.string().min(1).max(MAX_SEND_BODY_LENGTH),
    mentions: mentionsSchema.optional(),
    formatting: formattingSchema.optional(),
  })
  .strict();
export type MessagesEditParamsType = z.infer<typeof messagesEditParamsSchema>;

export const messagesDeleteParamsSchema = z
  .object({
    messageId: messageIdSchema,
    // False deletes from this device and the user's linked devices only.
    forEveryone: z.boolean(),
    // Fork addition (decision F55): delete just this attachment for me,
    // keeping the message and its text, as Signal's All media "Delete"
    // does for one item of an album. Synced to linked devices.
    attachmentIndex: z
      .number()
      .int()
      .min(0)
      .max(MAX_SEND_ATTACHMENTS)
      .optional(),
  })
  .strict()
  .refine(
    params => !(params.forEveryone && params.attachmentIndex !== undefined)
  );
export type MessagesDeleteParamsType = z.infer<
  typeof messagesDeleteParamsSchema
>;

// Fork addition (decision F63): a starred message is kept whatever the
// chat's disappearing-messages timer says. keep: true sets the timer
// aside on this device; keep: false puts it back, so a message whose time
// has passed then goes as it would have.
export const messagesKeepParamsSchema = z
  .object({
    messageId: messageIdSchema,
    keep: z.boolean(),
  })
  .strict();
export type MessagesKeepParamsType = z.infer<typeof messagesKeepParamsSchema>;

// Fork addition: uploads for sending. The client announces a file, sends
// its content in order in chunks, then names the upload in
// messages.sendText. Signal processes it as its composer does (images
// re-encoded without metadata, size limits by type). Unsent uploads expire.
export const attachmentsUploadBeginParamsSchema = z
  .object({
    contentType: z.string().min(1).max(255),
    fileName: z.string().min(1).max(255).optional(),
    size: z.number().int().min(1),
    // Fork addition (decision F19): a recorded voice note, sent the way
    // Signal's recorder sends one. The waveform is Signal's: up to 100
    // peaks of 0-255.
    voiceNote: z
      .object({
        durationSeconds: z
          .number()
          .min(0)
          .max(24 * 60 * 60),
        waveform: z.array(z.number().int().min(0).max(255)).max(100),
      })
      .strict()
      .optional(),
    // Fork addition (decision F54): a GIF from gifs.search (video/mp4),
    // sent with Signal's GIF flag so it loops without sound, as its GIF
    // picker sends one.
    gif: z.boolean().optional(),
  })
  .strict()
  .refine(
    params =>
      !params.voiceNote ||
      (params.contentType.startsWith('audio/') && !params.fileName)
  );
export type AttachmentsUploadBeginParamsType = z.infer<
  typeof attachmentsUploadBeginParamsSchema
>;

export type AttachmentsUploadBeginResultType = Readonly<{
  uploadId: string;
}>;

export const attachmentsUploadChunkParamsSchema = z
  .object({
    uploadId: z.string().uuid(),
    // Must equal the bytes received so far.
    offset: z.number().int().min(0),
    // Base64, at most MAX_ATTACHMENT_CHUNK_BYTES decoded.
    data: z
      .string()
      .min(1)
      .max(Math.ceil(MAX_ATTACHMENT_CHUNK_BYTES / 3) * 4),
  })
  .strict();
export type AttachmentsUploadChunkParamsType = z.infer<
  typeof attachmentsUploadChunkParamsSchema
>;

export type AttachmentsUploadChunkResultType = Readonly<{
  received: number;
  complete: boolean;
}>;

// Fork addition: forward a message, as Signal's Forward does, to any number
// of chats (Signal's dialog stops at five; Mike asked for no limit). Each
// chat is refused on its own for the same reasons sending would be.
export const MAX_FORWARD_CONVERSATIONS = 5000;

export const messagesForwardParamsSchema = z
  .object({
    messageId: messageIdSchema,
    conversationIds: z
      .array(conversationIdSchema)
      .min(1)
      .max(MAX_FORWARD_CONVERSATIONS),
    // Fork addition (decision F32): the message as edited in the dialog,
    // as Signal's Forward lets you edit it, plus @mentions. A mention goes
    // out as one in chats where that person is a member, and as "@Name"
    // text elsewhere. `attachmentIndexes` are the original's attachments
    // to keep.
    edit: z
      .object({
        body: z.string().max(MAX_SEND_BODY_LENGTH),
        mentions: mentionsSchema.optional(),
        formatting: formattingSchema.optional(),
        attachmentIndexes: z
          .array(z.number().int().min(0).max(MAX_SEND_ATTACHMENTS))
          .max(MAX_SEND_ATTACHMENTS),
      })
      .strict()
      .optional(),
    // Fork addition (decision F69): "Forward as single message". These
    // messages follow `messageId`, in this order, and their attachments
    // join its own (`edit.attachmentIndexes` count across all of them).
    // Needs `edit`, which carries the combined text.
    combine: z
      .array(messageIdSchema)
      .min(1)
      .max(MAX_SEND_ATTACHMENTS - 1)
      .optional(),
  })
  .strict()
  .refine(params => !params.combine || params.edit != null);
export type MessagesForwardParamsType = z.infer<
  typeof messagesForwardParamsSchema
>;

export type ForwardResultDTO = Readonly<{
  conversationId: string;
  ok: boolean;
  reason: SendBlockReasonType | 'notFound' | null;
}>;

export type MessagesForwardResultType = Readonly<{
  results: ReadonlyArray<ForwardResultDTO>;
}>;

// Fork addition: polls. A vote replaces our previous one; an empty list
// takes it back. polls.send creates a new poll in each chat, so one call
// can put the same poll in many groups; each copy has its own votes.
export const pollsVoteParamsSchema = z
  .object({
    messageId: messageIdSchema,
    optionIndexes: z.array(z.number().int().min(0).max(9)).max(10),
  })
  .strict();
export type PollsVoteParamsType = z.infer<typeof pollsVoteParamsSchema>;

export const pollsEndParamsSchema = z
  .object({ messageId: messageIdSchema })
  .strict();
export type PollsEndParamsType = z.infer<typeof pollsEndParamsSchema>;

// Signal's poll dialog counts characters as people see them (graphemes):
// at most 100 for the question and for each option.
const pollTextSchema = z
  .string()
  .trim()
  .min(1)
  .max(2000)
  .refine(value => hasAtMostGraphemes(value, 100));

export const pollsSendParamsSchema = z
  .object({
    conversationIds: z
      .array(conversationIdSchema)
      .min(1)
      .max(MAX_FORWARD_CONVERSATIONS),
    question: pollTextSchema,
    options: z.array(pollTextSchema).min(2).max(10),
    allowMultiple: z.boolean(),
  })
  .strict();
export type PollsSendParamsType = z.infer<typeof pollsSendParamsSchema>;

export type PollsSendResultType = Readonly<{
  results: ReadonlyArray<ForwardResultDTO>;
}>;

// Fork addition: Signal's sticker picker. Packs are the user's installed
// ones, in Signal's order; never their keys. Images come from Signal's own
// decrypted copies, re-encoded like thumbnails.
const stickerPackIdSchema = z.string().regex(/^[0-9a-f]{1,64}$/i);
const stickerIdSchema = z.number().int().min(0).max(10_000);

export const stickersGetPacksParamsSchema = z.object({}).strict();

export type PackStickerDTO = Readonly<{
  id: number;
  emoji: string | null;
}>;

export type StickerPackDTO = Readonly<{
  id: string;
  title: string;
  author: string;
  coverStickerId: number | null;
  stickers: ReadonlyArray<PackStickerDTO>;
}>;

export type StickersGetPacksResultType = Readonly<{
  packs: ReadonlyArray<StickerPackDTO>;
  // Signal's Recently used, newest first.
  recents: ReadonlyArray<
    Readonly<{ packId: string; stickerId: number; emoji: string | null }>
  >;
  // Fork addition (decision F61): Signal 8.36's Favorites, in its order,
  // and whether Signal offers favorites at all (a remote flag).
  favorites: ReadonlyArray<
    Readonly<{ packId: string; stickerId: number; emoji: string | null }>
  >;
  favoritesEnabled: boolean;
}>;

export const stickersSetFavoriteParamsSchema = z
  .object({
    packId: stickerPackIdSchema,
    stickerId: stickerIdSchema,
    favorite: z.boolean(),
  })
  .strict();
export type StickersSetFavoriteParamsType = z.infer<
  typeof stickersSetFavoriteParamsSchema
>;

// Fork addition (decision F65): Signal's Stickers screen. Installed packs
// in Signal's order, the Signal artist series, and packs received in
// messages that aren't installed; never their keys.
export const stickersGetManagerParamsSchema = z.object({}).strict();

export type StickerPackSummaryDTO = Readonly<{
  id: string;
  title: string;
  author: string;
  coverStickerId: number | null;
  stickerCount: number;
  installed: boolean;
}>;

export type StickersGetManagerResultType = Readonly<{
  installed: ReadonlyArray<StickerPackSummaryDTO>;
  blessed: ReadonlyArray<StickerPackSummaryDTO>;
  received: ReadonlyArray<StickerPackSummaryDTO>;
  // Whether Signal offers Hide for a received pack (a remote flag).
  hidingEnabled: boolean;
}>;

export const stickersUpdatePackParamsSchema = z
  .object({
    packId: stickerPackIdSchema,
    action: z.enum(['install', 'uninstall', 'hide']),
  })
  .strict();
export type StickersUpdatePackParamsType = z.infer<
  typeof stickersUpdatePackParamsSchema
>;

export const stickersGetImageParamsSchema = z
  .object({
    packId: stickerPackIdSchema,
    stickerId: stickerIdSchema,
    width: z.number().int().min(16).max(512).optional(),
  })
  .strict();
export type StickersGetImageParamsType = z.infer<
  typeof stickersGetImageParamsSchema
>;

export const messagesSendStickerParamsSchema = z
  .object({
    conversationId: conversationIdSchema,
    packId: stickerPackIdSchema,
    stickerId: stickerIdSchema,
    // Fork addition: a sticker reply, quoting this message as
    // messages.sendText does (decision F28).
    quoteMessageId: messageIdSchema.optional(),
  })
  .strict();
export type MessagesSendStickerParamsType = z.infer<
  typeof messagesSendStickerParamsSchema
>;

// Fork addition (decision F41): Signal 8.34's Share contact. Sends the card
// Signal's dialog would make for this person; the phone number goes unless
// `phone` is false, their nickname and note only when asked, as the dialog's
// checkboxes.
export const messagesSendContactParamsSchema = z
  .object({
    conversationId: conversationIdSchema,
    contactConversationId: conversationIdSchema,
    phone: z.boolean().optional(),
    nickname: z.boolean().optional(),
    note: z.boolean().optional(),
  })
  .strict();
export type MessagesSendContactParamsType = z.infer<
  typeof messagesSendContactParamsSchema
>;

// Fork addition: Signal's Settings, the parts that make sense for a
// linked computer without a screen. Each is Signal's own item, changed the
// way its Settings page changes it, so account-wide ones sync to the phone.
// Unlinking, deleting data, changing number and backups stay in Signal.
export const SKIN_TONES = [
  '',
  '1F3FB',
  '1F3FC',
  '1F3FD',
  '1F3FE',
  '1F3FF',
] as const;

export const settingsGetParamsSchema = z.object({}).strict();

// Fork addition (decision F36): Signal's Settings > Chats > "Import
// contacts": asks the phone to send its contacts again, with their photos.
export const contactsSyncParamsSchema = z.object({}).strict();
export type ContactsSyncResultType = Readonly<{ syncedAt: number }>;

const autoDownloadSchema = z
  .object({
    photos: z.boolean(),
    videos: z.boolean(),
    audio: z.boolean(),
    documents: z.boolean(),
  })
  .strict();

export const settingsSetParamsSchema = z.discriminatedUnion('key', [
  z.object({ key: z.literal('emojiSkinTone'), value: z.enum(SKIN_TONES) }),
  z.object({ key: z.literal('linkPreviews'), value: z.boolean() }),
  z.object({
    key: z.literal('sentMediaQuality'),
    value: z.enum(['standard', 'high']),
  }),
  z.object({ key: z.literal('keepMutedChatsArchived'), value: z.boolean() }),
  z.object({ key: z.literal('readReceipts'), value: z.boolean() }),
  z.object({ key: z.literal('typingIndicators'), value: z.boolean() }),
  z.object({ key: z.literal('sealedSenderIndicators'), value: z.boolean() }),
  z.object({
    key: z.literal('disappearingMessagesSeconds'),
    // Up to Signal's longest custom timer (a year).
    value: z
      .number()
      .int()
      .min(0)
      .max(366 * 24 * 60 * 60),
  }),
  z.object({
    key: z.literal('phoneNumberSharing'),
    value: z.enum(['everybody', 'nobody']),
  }),
  z.object({ key: z.literal('phoneNumberDiscoverable'), value: z.boolean() }),
  z.object({
    key: z.literal('notificationContent'),
    value: z.enum(['message', 'name', 'count', 'off']),
  }),
  z.object({ key: z.literal('notificationSound'), value: z.boolean() }),
  z.object({ key: z.literal('reactionNotifications'), value: z.boolean() }),
  z.object({ key: z.literal('autoDownload'), value: autoDownloadSchema }),
  // Turning stories off also deletes the stories we shared, as Signal's
  // confirmation says.
  z.object({ key: z.literal('storiesEnabled'), value: z.boolean() }),
]);
export type SettingsSetParamsType = z.infer<typeof settingsSetParamsSchema>;

export type SettingsDTO = Readonly<{
  emojiSkinTone: (typeof SKIN_TONES)[number];
  linkPreviews: boolean;
  sentMediaQuality: 'standard' | 'high';
  keepMutedChatsArchived: boolean;
  readReceipts: boolean;
  typingIndicators: boolean;
  sealedSenderIndicators: boolean;
  disappearingMessagesSeconds: number;
  phoneNumberSharing: 'everybody' | 'nobody';
  phoneNumberDiscoverable: boolean;
  notificationContent: 'message' | 'name' | 'count' | 'off';
  notificationSound: boolean;
  reactionNotifications: boolean;
  autoDownload: z.infer<typeof autoDownloadSchema>;
  storiesEnabled: boolean;
  // Signal's Settings > Privacy > Blocked: shown, not changed, there.
  blocked: ReadonlyArray<BlockedDTO>;
}>;

export type BlockedDTO = Readonly<{
  conversationId: string;
  type: 'direct' | 'group';
  title: string;
  // Milliseconds since the epoch, when Signal recorded it.
  blockedAt: number | null;
  avatarColor: string | null;
  avatarVersion: string | null;
}>;

export type SettingsGetResultType = Readonly<{ settings: SettingsDTO }>;

// Fork addition: Signal's profile editor. Same limits as its editor; the
// first name is required. The username is shown, not changed (Signal's
// username flow needs its server round trips and confirmation).
export const PROFILE_NAME_MAX_GRAPHEMES = 26;
export const PROFILE_NAME_MAX_BYTES = 128;
export const PROFILE_ABOUT_MAX_GRAPHEMES = 140;
export const PROFILE_ABOUT_MAX_BYTES = 512;

export const profileGetParamsSchema = z.object({}).strict();

export const profileSetParamsSchema = z
  .object({
    firstName: z.string().max(PROFILE_NAME_MAX_BYTES),
    familyName: z.string().max(PROFILE_NAME_MAX_BYTES),
    aboutText: z.string().max(PROFILE_ABOUT_MAX_BYTES),
    aboutEmoji: z.string().max(64),
  })
  .strict();
export type ProfileSetParamsType = z.infer<typeof profileSetParamsSchema>;

// The new photo as an image file; Signal re-encodes it as a 512px square
// JPEG, as its avatar editor does. Null removes the photo.
export const MAX_PROFILE_AVATAR_BYTES = 600 * 1024;
export const profileSetAvatarParamsSchema = z
  .object({
    data: z
      .string()
      .max(Math.ceil(MAX_PROFILE_AVATAR_BYTES / 3) * 4)
      .nullable(),
  })
  .strict();
export type ProfileSetAvatarParamsType = z.infer<
  typeof profileSetAvatarParamsSchema
>;

export type ProfileDTO = Readonly<{
  // Our own conversation (Note to Self); its photo is the profile photo.
  conversationId: string;
  firstName: string;
  familyName: string;
  aboutText: string;
  aboutEmoji: string;
  username: string | null;
  avatarColor: string | null;
  avatarVersion: string | null;
}>;

export type ProfileGetResultType = Readonly<{ profile: ProfileDTO }>;

// Fork addition: typing indicators, as Signal's composer sends them. `true`
// while the user types (Signal throttles, refreshes and pauses it, and
// sends nothing when the typing indicators setting is off); `false` when
// the draft is cleared.
export const conversationsSetTypingParamsSchema = z
  .object({
    conversationId: conversationIdSchema,
    typing: z.boolean(),
  })
  .strict();
export type ConversationsSetTypingParamsType = z.infer<
  typeof conversationsSetTypingParamsSchema
>;

// Fork addition: Signal's chat menu actions (decision F15). Each is the
// Redux action Signal's own menu dispatches, so it syncs the same way.
// `mute.durationMs` null mutes always. Pinning past Signal's limit fails
// with PRECONDITION_FAILED.
const conversationChangeSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('mute'),
    durationMs: z
      .number()
      .int()
      .min(60_000)
      .max(366 * 24 * 60 * 60 * 1000)
      .nullable(),
  }),
  z.object({ action: z.literal('unmute') }),
  z.object({ action: z.literal('pin'), value: z.boolean() }),
  // Fork addition (decision F66): move a pinned chat to this place in the
  // pinned list, as dragging it there; synced like Signal's own pin order.
  z.object({
    action: z.literal('movePin'),
    index: z.number().int().min(0).max(100),
  }),
  z.object({ action: z.literal('archive'), value: z.boolean() }),
  z.object({ action: z.literal('markUnread') }),
  z.object({
    action: z.literal('disappearingMessages'),
    seconds: z
      .number()
      .int()
      .min(0)
      .max(366 * 24 * 60 * 60),
  }),
  z.object({ action: z.literal('block') }),
  // Unblocking and accepting a message request are the same in Signal.
  z.object({ action: z.literal('accept') }),
  z.object({ action: z.literal('delete') }),
  // Fork addition (decision F36): which photo a direct chat shows. 'auto'
  // follows the phone's setting, as Signal does.
  z.object({
    action: z.literal('photoSource'),
    value: z.enum(['auto', 'contact', 'profile']),
  }),
  // Fork addition (decision F46): Signal's "Nickname" dialog, with its byte
  // limits (the page also keeps its grapheme limits). Synced to your phone
  // and other devices as Signal's own dialog does. Empty clears.
  z.object({
    action: z.literal('nickname'),
    givenName: z.string().max(128),
    familyName: z.string().max(128),
    note: z.string().max(240),
  }),
  // Fork addition (decision F55): Signal's "Remove" for a person. They
  // leave your contact lists and stop getting your profile; the chat stays.
  // Synced as Signal's own Remove is. Messaging them again restores them.
  z.object({ action: z.literal('remove') }),
]);

export const conversationsUpdateParamsSchema = z
  .object({
    conversationId: conversationIdSchema,
    change: conversationChangeSchema,
  })
  .strict();
export type ConversationsUpdateParamsType = z.infer<
  typeof conversationsUpdateParamsSchema
>;

// Fork addition: what Signal's chat details and "About" pages show
// (decision F16). Needs contacts.read, since it carries phone numbers and
// usernames, exactly where Signal shows them.
export const conversationsGetDetailsParamsSchema = z
  .object({ conversationId: conversationIdSchema })
  .strict();
export type ConversationsGetDetailsParamsType = z.infer<
  typeof conversationsGetDetailsParamsSchema
>;

export type DetailsMemberDTO = Readonly<{
  conversationId: string;
  author: AuthorDTO | null;
  admin: boolean;
  me: boolean;
}>;

export type ConversationDetailsDTO = Readonly<{
  conversationId: string;
  type: 'direct' | 'group';
  title: string;
  // Direct chats. Null when Signal has nothing to show.
  profileName: string | null;
  nickname: string | null;
  // Fork addition (decision F46): the two parts, for editing.
  nicknameGivenName: string | null;
  nicknameFamilyName: string | null;
  note: string | null;
  // With its emoji, as Signal writes it.
  about: string | null;
  // Formatted, and only when Signal shows it.
  phoneNumber: string | null;
  username: string | null;
  verified: boolean;
  systemContact: boolean;
  sharedGroups: ReadonlyArray<string>;
  // Groups.
  description: string | null;
  members: ReadonlyArray<DetailsMemberDTO>;
  // Invited, and asking to join through the group link.
  pendingCount: number;
  requestingCount: number;
  // Only for admins, and only while the link is on, as in Signal.
  groupLink: string | null;
  areWeAdmin: boolean;
  canEditGroupInfo: boolean;
  canAddMembers: boolean;
  // Fork additions (decision F21), as Signal's group details page shows
  // them. Requests are listed only for admins.
  invites: ReadonlyArray<GroupInviteDTO>;
  requests: ReadonlyArray<GroupRequestDTO>;
  groupLinkEnabled: boolean;
  groupLinkApproval: boolean;
  // 'admins' or 'all', as Signal's "Permissions" page.
  addMembersAccess: 'all' | 'admins';
  editInfoAccess: 'all' | 'admins';
  sendMessagesAccess: 'all' | 'admins';
  // Signal offers "Send messages: only admins" only when every member
  // supports it.
  canAnnounce: boolean;
  // Signal keeps the last admin from leaving while others remain.
  canLeave: boolean;
  // Fork addition (decision F36): direct chats with someone else only.
  photo: PhotoSourcesDTO | null;
}>;

export type PhotoSourcesDTO = Readonly<{
  // Whether Signal has each photo: the one from the phone's contacts
  // (contact sync) and the person's Signal profile photo.
  contact: boolean;
  profile: boolean;
  shown: 'contact' | 'profile' | null;
  choice: 'auto' | 'contact' | 'profile';
  // The phone's account-wide setting, which 'auto' follows.
  preferContactPhotos: boolean;
}>;

export type GroupInviteDTO = Readonly<{
  conversationId: string;
  author: AuthorDTO | null;
  // Who sent the invite; null when unknown.
  invitedBy: AuthorDTO | null;
  invitedByMe: boolean;
}>;

export type GroupRequestDTO = Readonly<{
  conversationId: string;
  author: AuthorDTO | null;
}>;

export type ConversationsGetDetailsResultType = Readonly<{
  details: ConversationDetailsDTO;
}>;

// Fork addition (decision F73): the same key for a chat on every device of
// the account, so Backchannel apps can sync per-chat settings through Note
// to Self (format set by Backchannel Android, MARKERS.md): "aci:<ACI,
// lowercase>" for 1:1 chats, "group:<group id, standard base64>" for
// groups. A deliberate exception to the no-internal-ids rule above, behind
// contacts.read. Chats without an ACI have none.
// Fork addition (decision F82): with `conversationIds`, the keys of just
// those (listed or not, such as a group member), plus their profile names.
export const conversationsGetSyncKeysParamsSchema = z
  .object({
    conversationIds: z.array(conversationIdSchema).max(100).optional(),
  })
  .strict();
export type ConversationsGetSyncKeysParamsType = z.infer<
  typeof conversationsGetSyncKeysParamsSchema
>;
export type ConversationsGetSyncKeysResultType = Readonly<{
  // conversationId -> key, for listed chats.
  keys: Readonly<Record<string, string>>;
  profileNames?: Readonly<Record<string, string>>;
}>;

// Fork addition: Signal's message search (decision F17), the same full-text
// query as Signal's search box, across all chats or in one.
export const messagesSearchParamsSchema = z
  .object({
    query: z
      .string()
      .max(200)
      .refine(query => query.trim().length > 0),
    conversationId: conversationIdSchema.optional(),
    limit: z.number().int().min(1).max(LIMITS.maxSearchResults).optional(),
    // Signal's unread filter: only unread messages (decision F34).
    onlyUnread: z.boolean().optional(),
  })
  .strict();
export type MessagesSearchParamsType = z.infer<
  typeof messagesSearchParamsSchema
>;

export type TextRangeDTO = Readonly<{ start: number; length: number }>;

export type SearchResultDTO = Readonly<{
  message: MessageDTO;
  // The part of `message.body` Signal shows as the snippet, and the matched
  // words in it, in `body` positions. Null when it can't be placed.
  snippet: TextRangeDTO | null;
  highlights: ReadonlyArray<TextRangeDTO>;
}>;

export type MessagesSearchResultType = Readonly<{
  // Newest first, as Signal lists them.
  results: ReadonlyArray<SearchResultDTO>;
}>;

// Fork addition (decision F31): a chat's media, files, voice notes and
// links, newest first, as Signal's "All media" view lists them.
export const MediaKind = {
  Media: 'media',
  Audio: 'audio',
  Files: 'files',
  Links: 'links',
} as const;
export type MediaKindType = (typeof MediaKind)[keyof typeof MediaKind];

export const mediaListParamsSchema = z
  .object({
    conversationId: conversationIdSchema,
    kind: z.enum([
      MediaKind.Media,
      MediaKind.Audio,
      MediaKind.Files,
      MediaKind.Links,
    ]),
    limit: z.number().int().min(1).max(LIMITS.maxMessagePage).optional(),
    // Opaque to clients: pass back `nextCursor` to page further back.
    cursor: z
      .string()
      .regex(/^\d{1,16}\.\d{1,16}$/)
      .optional(),
  })
  .strict();
export type MediaListParamsType = z.infer<typeof mediaListParamsSchema>;

export type MediaItemDTO = Readonly<{
  messageId: string;
  // The attachment's index in the message, or for links the preview's.
  index: number;
}>;

export type MediaListResultType = Readonly<{
  items: ReadonlyArray<MediaItemDTO>;
  // The messages the items are in, once each.
  messages: ReadonlyArray<MessageDTO>;
  nextCursor: string | null;
}>;

// Fork addition (decision F34): Signal's chat folders, as the tabs over its
// chat list. Empty until you make a folder of your own, as in Signal.
export const chatFoldersListParamsSchema = z.object({}).strict();

export type ChatFolderDTO = Readonly<{
  id: string;
  // Empty for the "All chats" folder.
  name: string;
  all: boolean;
  showOnlyUnread: boolean;
  showMutedChats: boolean;
  includeAllIndividualChats: boolean;
  includeAllGroupChats: boolean;
  includedConversationIds: ReadonlyArray<string>;
  excludedConversationIds: ReadonlyArray<string>;
}>;

export type ChatFoldersListResultType = Readonly<{
  folders: ReadonlyArray<ChatFolderDTO>;
}>;

// Fork addition (decision F35): Signal's "Safety number changed" dialog.
// `changed` lists the people in a chat whose new safety number stops a
// send; `accept` approves the ones the user chose to send anyway to, as
// the dialog's "Send anyway" does. Nothing is accepted without that call.
export const safetyNumbersChangedParamsSchema = z
  .object({ conversationId: conversationIdSchema })
  .strict();
export type SafetyNumbersChangedParamsType = z.infer<
  typeof safetyNumbersChangedParamsSchema
>;
export type SafetyNumbersChangedResultType = Readonly<{
  contacts: ReadonlyArray<Readonly<{ conversationId: string; title: string }>>;
}>;

export const safetyNumbersAcceptParamsSchema = z
  .object({
    conversationId: conversationIdSchema,
    contactIds: z.array(conversationIdSchema).min(1).max(1000),
  })
  .strict();
export type SafetyNumbersAcceptParamsType = z.infer<
  typeof safetyNumbersAcceptParamsSchema
>;

// Fork addition (decision F82): Backchannel's in-chat filter ("Messages
// from…", "Jump to date") and side chat links. Newest first; pass back
// `nextCursor` to look further back.
export const messagesScanParamsSchema = z
  .object({
    conversationId: conversationIdSchema,
    cursor: messageIdSchema.optional(),
    authorId: conversationIdSchema.optional(),
    text: z.string().max(200).optional(),
    before: z.number().int().min(0).optional(),
    sentAt: z.number().int().min(0).optional(),
    limit: z.number().int().min(1).max(LIMITS.maxMessagePage).optional(),
  })
  .strict();
export type MessagesScanParamsType = z.infer<typeof messagesScanParamsSchema>;
export type MessagesScanResultType = Readonly<{
  messages: ReadonlyArray<MessageDTO>;
  nextCursor: string | null;
}>;

// Fork addition (decision F81): Signal's "View safety number" screen for a
// 1:1 chat. `get` gives the 60 digits in 12 blocks, the QR code's bytes
// (base64) and whether you marked them verified; `setVerified` is the
// screen's "Mark as verified" / "Clear verification".
export const safetyNumbersGetParamsSchema = z
  .object({ conversationId: conversationIdSchema })
  .strict();
export type SafetyNumbersGetParamsType = z.infer<
  typeof safetyNumbersGetParamsSchema
>;
export type SafetyNumbersGetResultType = Readonly<{
  available: boolean;
  numberBlocks: ReadonlyArray<string>;
  qr: string | null;
  verified: boolean;
}>;

export const safetyNumbersSetVerifiedParamsSchema = z
  .object({ conversationId: conversationIdSchema, verified: z.boolean() })
  .strict();
export type SafetyNumbersSetVerifiedParamsType = z.infer<
  typeof safetyNumbersSetVerifiedParamsSchema
>;
export type SafetyNumbersSetVerifiedResultType = Readonly<{
  verified: boolean;
  // Their safety number changed meanwhile: show the new one first.
  changed: boolean;
}>;

// Fork additions: Signal's compose button (decision F20). contacts.list is
// the people its "New chat" and "New group" lists offer.
export const contactsListParamsSchema = z
  .object({ forGroup: z.boolean().optional() })
  .strict();
export type ContactsListParamsType = z.infer<typeof contactsListParamsSchema>;

export type ContactDTO = Readonly<{
  conversationId: string;
  title: string;
  avatarColor: string | null;
  avatarVersion: string | null;
  noteToSelf: boolean;
  // As in ConversationDetailsDTO: only where Signal shows them.
  about: string | null;
  username: string | null;
  phoneNumber: string | null;
}>;

export type ContactsListResultType = Readonly<{
  contacts: ReadonlyArray<ContactDTO>;
}>;

// A username (with its discriminator) or a phone number, as typed in
// Signal's "New chat" search; Signal asks its server who it is.
export const conversationsFindParamsSchema = z
  .object({ query: z.string().min(1).max(64) })
  .strict();
export type ConversationsFindParamsType = z.infer<
  typeof conversationsFindParamsSchema
>;

// Opens a chat with a contact from contacts.list or conversations.find, so
// messages.list and messages.sendText work before it has any messages.
export const conversationsOpenParamsSchema = z
  .object({ conversationId: conversationIdSchema })
  .strict();
export type ConversationsOpenParamsType = z.infer<
  typeof conversationsOpenParamsSchema
>;

export type ConversationsOpenResultType = Readonly<{
  conversation: ConversationDTO;
}>;

// Signal's "New group": a name, members from contacts.list (forGroup), an
// optional photo (base64, any image; Signal's square JPEG is made from it)
// and the disappearing messages timer.
export const MAX_GROUP_NAME_GRAPHEMES = 32;
export const groupsCreateParamsSchema = z
  .object({
    name: z.string().min(1).max(256),
    memberIds: z.array(conversationIdSchema).max(1000),
    avatar: z
      .string()
      .max(Math.ceil(MAX_PROFILE_AVATAR_BYTES / 3) * 4)
      .optional(),
    disappearingSeconds: z.number().int().min(0).optional(),
  })
  .strict();
export type GroupsCreateParamsType = z.infer<typeof groupsCreateParamsSchema>;

// Fork addition: Signal's group details page (decision F21). Each change is
// one group change, as Signal makes it; Signal's group server checks the
// user may make it. Member ids come from conversations.getDetails (members,
// invites, requests) or contacts.list (forGroup).
export const MAX_GROUP_DESCRIPTION_GRAPHEMES = 480;
const groupAccessSchema = z.enum(['all', 'admins']);
const groupChangeSchema = z.discriminatedUnion('action', [
  // Name, description and photo, as Signal's "Edit group" dialog. A null
  // avatar removes the photo; an empty description clears it.
  z.object({
    action: z.literal('setInfo'),
    name: z.string().min(1).max(256).optional(),
    description: z.string().max(8192).optional(),
    avatar: z
      .string()
      .max(Math.ceil(MAX_PROFILE_AVATAR_BYTES / 3) * 4)
      .nullable()
      .optional(),
  }),
  z.object({
    action: z.literal('addMembers'),
    memberIds: z.array(conversationIdSchema).min(1).max(1000),
  }),
  z.object({
    action: z.literal('removeMember'),
    memberId: conversationIdSchema,
  }),
  z.object({
    action: z.literal('setAdmin'),
    memberId: conversationIdSchema,
    admin: z.boolean(),
  }),
  z.object({
    action: z.literal('approveRequest'),
    memberId: conversationIdSchema,
  }),
  z.object({
    action: z.literal('denyRequest'),
    memberId: conversationIdSchema,
  }),
  z.object({
    action: z.literal('revokeInvites'),
    memberIds: z.array(conversationIdSchema).min(1).max(1000),
  }),
  z.object({ action: z.literal('groupLink'), enabled: z.boolean() }),
  z.object({ action: z.literal('resetGroupLink') }),
  z.object({ action: z.literal('groupLinkApproval'), required: z.boolean() }),
  z.object({
    action: z.literal('permissions'),
    addMembers: groupAccessSchema.optional(),
    editInfo: groupAccessSchema.optional(),
    sendMessages: groupAccessSchema.optional(),
  }),
  z.object({ action: z.literal('leave') }),
]);
export type GroupChangeType = z.infer<typeof groupChangeSchema>;

export const groupsUpdateParamsSchema = z
  .object({
    conversationId: conversationIdSchema,
    change: groupChangeSchema,
  })
  .strict();
export type GroupsUpdateParamsType = z.infer<typeof groupsUpdateParamsSchema>;

export type TypistDTO = Readonly<{
  authorConversationId: string;
  author: AuthorDTO | null;
}>;

export type TypingChangedDTO = Readonly<{
  conversationId: string;
  typists: ReadonlyArray<TypistDTO>;
}>;

export const notificationsSetHandledParamsSchema = z
  .object({
    handled: z.boolean(),
  })
  .strict();

// Why Signal refused to send. Signal never asks the user on the app's behalf
// (no safety-number prompt, no implicit message-request acceptance); the user
// resolves these in Signal itself.
export const SendBlockReason = {
  Expired: 'expired',
  InvalidConversation: 'invalidConversation',
  Blocked: 'blocked',
  LeftGroup: 'leftGroup',
  MessageRequest: 'messageRequest',
  Unregistered: 'unregistered',
  ProfileSharingRequired: 'profileSharingRequired',
  PendingApproval: 'pendingApproval',
  AnnouncementOnly: 'announcementOnly',
  Terminated: 'terminated',
  UntrustedIdentity: 'untrustedIdentity',
  TooLong: 'tooLong',
  // Fork additions.
  AttachmentTooLarge: 'attachmentTooLarge',
  PollsNotSupported: 'pollsNotSupported',
  PollEnded: 'pollEnded',
  NotForwardable: 'notForwardable',
  NotDownloaded: 'notDownloaded',
} as const;
export type SendBlockReasonType =
  (typeof SendBlockReason)[keyof typeof SendBlockReason];

export const SERVICE_PARAM_SCHEMAS = {
  [Method.ConversationsList]: conversationsListParamsSchema,
  [Method.ConversationsGet]: conversationsGetParamsSchema,
  [Method.MessagesList]: messagesListParamsSchema,
  [Method.MessagesGet]: messagesGetParamsSchema,
  [Method.MessagesSendText]: messagesSendTextParamsSchema,
  [Method.MessagesMarkRead]: messagesMarkReadParamsSchema,
  [Method.ConversationsGetAvatar]: conversationsGetAvatarParamsSchema,
  [Method.ConversationsGetMembers]: conversationsGetMembersParamsSchema,
  [Method.MessagesReact]: messagesReactParamsSchema,
  [Method.ReactionsGetPreferred]: reactionsGetPreferredParamsSchema,
  [Method.AttachmentsGetThumbnail]: attachmentsGetThumbnailParamsSchema,
  [Method.AttachmentsRead]: attachmentsReadParamsSchema,
  [Method.AttachmentsDownload]: attachmentsDownloadParamsSchema,
  [Method.MessagesEdit]: messagesEditParamsSchema,
  [Method.MessagesDelete]: messagesDeleteParamsSchema,
  [Method.MessagesKeep]: messagesKeepParamsSchema,
  [Method.AttachmentsUploadBegin]: attachmentsUploadBeginParamsSchema,
  [Method.AttachmentsUploadChunk]: attachmentsUploadChunkParamsSchema,
  [Method.MessagesForward]: messagesForwardParamsSchema,
  [Method.EmojiGetCatalog]: emojiGetCatalogParamsSchema,
  [Method.EmojiMarkUsed]: emojiMarkUsedParamsSchema,
  [Method.PollsVote]: pollsVoteParamsSchema,
  [Method.PollsEnd]: pollsEndParamsSchema,
  [Method.PollsSend]: pollsSendParamsSchema,
  [Method.StickersGetPacks]: stickersGetPacksParamsSchema,
  [Method.StickersGetManager]: stickersGetManagerParamsSchema,
  [Method.StickersUpdatePack]: stickersUpdatePackParamsSchema,
  [Method.StickersGetImage]: stickersGetImageParamsSchema,
  [Method.StickersSetFavorite]: stickersSetFavoriteParamsSchema,
  [Method.MessagesSendSticker]: messagesSendStickerParamsSchema,
  [Method.MessagesSendContact]: messagesSendContactParamsSchema,
  [Method.SettingsGet]: settingsGetParamsSchema,
  [Method.SettingsSet]: settingsSetParamsSchema,
  [Method.ProfileGet]: profileGetParamsSchema,
  [Method.ProfileSet]: profileSetParamsSchema,
  [Method.ProfileSetAvatar]: profileSetAvatarParamsSchema,
  [Method.ConversationsSetTyping]: conversationsSetTypingParamsSchema,
  [Method.ConversationsUpdate]: conversationsUpdateParamsSchema,
  [Method.ConversationsGetDetails]: conversationsGetDetailsParamsSchema,
  [Method.ConversationsGetSyncKeys]: conversationsGetSyncKeysParamsSchema,
  [Method.MessagesSearch]: messagesSearchParamsSchema,
  [Method.ContactsList]: contactsListParamsSchema,
  [Method.ConversationsFind]: conversationsFindParamsSchema,
  [Method.ConversationsOpen]: conversationsOpenParamsSchema,
  [Method.GroupsCreate]: groupsCreateParamsSchema,
  [Method.GroupsUpdate]: groupsUpdateParamsSchema,
  [Method.MessagesLocateQuote]: messagesLocateQuoteParamsSchema,
  [Method.LinkPreviewsFetch]: linkPreviewsFetchParamsSchema,
  [Method.MediaList]: mediaListParamsSchema,
  [Method.ChatFoldersList]: chatFoldersListParamsSchema,
  [Method.SafetyNumbersChanged]: safetyNumbersChangedParamsSchema,
  [Method.SafetyNumbersAccept]: safetyNumbersAcceptParamsSchema,
  [Method.SafetyNumbersGet]: safetyNumbersGetParamsSchema,
  [Method.MessagesScan]: messagesScanParamsSchema,
  [Method.SafetyNumbersSetVerified]: safetyNumbersSetVerifiedParamsSchema,
  [Method.ContactsSync]: contactsSyncParamsSchema,
  [Method.MessagesGetEditHistory]: messagesGetEditHistoryParamsSchema,
  [Method.MessagesGetDetails]: messagesGetDetailsParamsSchema,
  [Method.GifsSearch]: gifsSearchParamsSchema,
  [Method.GifsRead]: gifsReadParamsSchema,
} as const satisfies Record<ServiceMethodType, z.ZodType>;

export type ConversationsListParamsType = z.infer<
  typeof conversationsListParamsSchema
>;
export type ConversationsGetParamsType = z.infer<
  typeof conversationsGetParamsSchema
>;

// Public conversation DTO. Never add internal identifiers (service ids, group
// ids, profile keys, e164s) or storage paths here.
export type ConversationDTO = Readonly<{
  id: string;
  type: 'direct' | 'group';
  title: string;
  unreadCount: number;
  unreadMentionsCount: number;
  markedUnread: boolean;
  lastActivityAt: number | null;
  muted: boolean;
  archived: boolean;
  pinned: boolean;
  blocked: boolean;
  noteToSelf: boolean;
  messageRequestPending: boolean;
  memberCount: number | null;
  // Signal's avatar color (A100...A210), used for initials when there is no
  // photo.
  avatarColor: string | null;
  // Changes whenever the photo does; null when there is none. Fetch the
  // photo with conversations.getAvatar.
  avatarVersion: string | null;
  // Fork addition: the chat list's preview line.
  lastMessage: LastMessageDTO | null;
  // Fork addition: position among pinned chats (0 first), as Signal orders
  // them; null when not pinned.
  pinnedIndex: number | null;
  // Fork addition (F15): when a mute ends, in ms since the epoch; a very
  // large number for "always"; null when not muted.
  mutedUntil: number | null;
  // Fork addition (F15): the chat's disappearing messages timer in
  // seconds; 0 when off.
  disappearingSeconds: number;
  // Fork addition (F15): false in groups where only admins may change the
  // timer and we aren't one.
  canChangeTimer: boolean;
}>;

export type LastMessageDTO = Readonly<{
  // With mentions written out as @Name. Null for a deleted message.
  text: string | null;
  // Groups: who wrote it ("You" for the user), as Signal shows it.
  author: string | null;
  deleted: boolean;
  // Fork addition: when the last message is the user's own, how far it got
  // (Signal's checkmarks in the chat list); null otherwise.
  status: MessageSendStatusType | null;
}>;

export type ConversationsListResultType = Readonly<{
  conversations: ReadonlyArray<ConversationDTO>;
  nextCursor: string | null;
}>;

export type MessagesListParamsType = z.infer<typeof messagesListParamsSchema>;
export type MessagesGetParamsType = z.infer<typeof messagesGetParamsSchema>;

// What a message shows. `text` covers any message with a body and/or
// attachments; everything Signal can render but this API does not yet
// describe is `unsupported`.
export const MessageKind = {
  Text: 'text',
  Sticker: 'sticker',
  ViewOnce: 'viewOnce',
  Deleted: 'deleted',
  Unsupported: 'unsupported',
  // Fork addition: see `poll`.
  Poll: 'poll',
  // Fork addition: see `contact`.
  Contact: 'contact',
} as const;
export type MessageKindType = (typeof MessageKind)[keyof typeof MessageKind];

export type MentionDTO = Readonly<{
  start: number;
  length: number;
  // Null when the mentioned person has no conversation on this device.
  conversationId: string | null;
  // Fork addition: the name Signal shows for the mention (without "@").
  title: string | null;
}>;

// Fork addition: text styles, over `body` offsets.
export type FormattingDTO = Readonly<{
  start: number;
  length: number;
  style: 'bold' | 'italic' | 'strikethrough' | 'monospace' | 'spoiler';
}>;

// Fork addition. Fetch the image with attachments.getThumbnail and
// `preview`.
export type LinkPreviewDTO = Readonly<{
  url: string;
  title: string | null;
  description: string | null;
  domain: string | null;
  hasImage: boolean;
}>;

// Metadata only. Attachment content and storage paths never cross the bridge
// through this type.
export type AttachmentMetadataDTO = Readonly<{
  contentType: string;
  size: number;
  fileName: string | null;
  width: number | null;
  height: number | null;
  // Fork additions. `ready`: attachments.read works; `notDownloaded`: ask
  // with attachments.download.
  state: 'ready' | 'downloading' | 'notDownloaded' | 'failed';
  // attachments.getThumbnail can return a preview image now.
  hasThumbnail: boolean;
  isVoiceMessage: boolean;
  isGif: boolean;
  caption: string | null;
  blurHash: string | null;
}>;

// Fork addition (decision F41): a shared contact card, as Signal's bubble
// and contact detail page show it. Its numbers, emails and addresses are
// message content, like the body.
export type ContactCardFieldDTO = Readonly<{
  value: string;
  // Signal's label: Home, Mobile, Work, or the sender's own.
  label: string;
}>;

export type ContactCardDTO = Readonly<{
  name: string | null;
  organization: string | null;
  numbers: ReadonlyArray<ContactCardFieldDTO>;
  emails: ReadonlyArray<ContactCardFieldDTO>;
  addresses: ReadonlyArray<ContactCardFieldDTO>;
  // attachments.read with `contact: true` works.
  hasAvatar: boolean;
  // Our chat with this person, when they are on Signal and we have one.
  conversationId: string | null;
}>;

// Fork addition.
export type StickerDTO = Readonly<{
  emoji: string | null;
  width: number | null;
  height: number | null;
  // attachments.read with `sticker: true` works.
  ready: boolean;
  // Fork addition (decision F61): which sticker it is, for
  // stickers.setFavorite. Never the pack's key.
  packId: string | null;
  stickerId: number | null;
}>;

// Who wrote a message, as Signal shows it in that conversation.
export type MemberLabelDTO = Readonly<{
  text: string;
  emoji: string | null;
}>;

export type AuthorDTO = Readonly<{
  title: string;
  avatarColor: string | null;
  // As in ConversationDTO; pass authorConversationId to
  // conversations.getAvatar.
  avatarVersion: string | null;
  // Groups only: Signal's color for this member's name ('000'...'350').
  nameColor: string | null;
  // Groups only: the label this member set for themselves in the group.
  label: MemberLabelDTO | null;
}>;

export type QuoteDTO = Readonly<{
  authorConversationId: string | null;
  author: AuthorDTO | null;
  sentAt: number | null;
  text: string | null;
  mentions: ReadonlyArray<MentionDTO>;
  formatting: ReadonlyArray<FormattingDTO>;
  // Fork addition: the quoted message's first attachment, as Signal shows
  // it in the quote (a thumbnail, or the kind of file).
  attachment: QuoteAttachmentDTO | null;
  // Fork addition: a private reply's group (Signal 8.39 sends it with the
  // quote): the group chat, or null when this device doesn't have it.
  group: Readonly<{
    conversationId: string | null;
    title: string | null;
  }> | null;
}>;

export type QuoteAttachmentDTO = Readonly<{
  contentType: string;
  fileName: string | null;
  isVoiceMessage: boolean;
  isGif: boolean;
  // attachments.getThumbnail with `quote: true` returns it.
  hasThumbnail: boolean;
}>;

export type ReactionDTO = Readonly<{
  emoji: string;
  authorConversationId: string;
  fromMe: boolean;
}>;

// Outgoing messages only. `paused` means Signal needs the user to complete a
// challenge in Signal before it can send; `partiallySent` means some
// recipients failed.
export const MessageSendStatus = {
  Sending: 'sending',
  Paused: 'paused',
  Failed: 'failed',
  PartiallySent: 'partiallySent',
  Sent: 'sent',
  Delivered: 'delivered',
  Read: 'read',
  Viewed: 'viewed',
} as const;
export type MessageSendStatusType =
  (typeof MessageSendStatus)[keyof typeof MessageSendStatus];

// Public message DTO. Never add service ids, e164s, keys, attachment paths,
// or raw protobufs here.
export type MessageDTO = Readonly<{
  id: string;
  conversationId: string;
  direction: 'incoming' | 'outgoing';
  kind: MessageKindType;
  authorConversationId: string | null;
  author: AuthorDTO | null;
  sentAt: number;
  receivedAt: number | null;
  body: string | null;
  // True when `body` is the first part of a long message.
  bodyTruncated: boolean;
  mentions: ReadonlyArray<MentionDTO>;
  attachments: ReadonlyArray<AttachmentMetadataDTO>;
  sticker: StickerDTO | null;
  // Fork additions.
  formatting: ReadonlyArray<FormattingDTO>;
  previews: ReadonlyArray<LinkPreviewDTO>;
  canEdit: boolean;
  canDeleteForEveryone: boolean;
  poll: PollDTO | null;
  contact: ContactCardDTO | null;
  quote: QuoteDTO | null;
  edited: boolean;
  // Disappearing messages: clients must discard the message by this time.
  expiresAt: number | null;
  // Incoming only; null for outgoing.
  read: boolean | null;
  // Outgoing only; null for incoming.
  sendStatus: MessageSendStatusType | null;
  // One entry per person who reacted, oldest first.
  reactions: ReadonlyArray<ReactionDTO>;
}>;

// Fork addition: a poll as Signal's timeline shows it. Votes are the newest
// one per voter that has been sent; our own unsent vote is `pending`.
export type PollOptionDTO = Readonly<{
  text: string;
  // Conversation ids of the people who picked this option.
  voters: ReadonlyArray<string>;
  // Whether our own vote includes it (the sent one, or the pending one).
  mine: boolean;
}>;

export type PollDTO = Readonly<{
  question: string;
  allowMultiple: boolean;
  options: ReadonlyArray<PollOptionDTO>;
  uniqueVoters: number;
  ended: boolean;
  // Our vote is still being sent.
  pending: boolean;
  // Signal would offer End poll (our own poll, still open).
  canEnd: boolean;
}>;

export type MessagesListResultType = Readonly<{
  // Oldest first.
  messages: ReadonlyArray<MessageDTO>;
  nextCursor: string | null;
}>;

export type ErrorType = Readonly<{
  code: ErrorCodeType;
  message: string;
  // Only on PRECONDITION_FAILED from messages.sendText.
  reason?: SendBlockReasonType;
}>;

export type ResponseType =
  | Readonly<{ id: string; result: unknown }>
  | Readonly<{ id: string | null; error: ErrorType }>;

export function negotiateVersion(
  offered: ReadonlyArray<number>
): number | undefined {
  let best: number | undefined;
  for (const version of offered) {
    if (
      SUPPORTED_PROTOCOL_VERSIONS.includes(version) &&
      (best === undefined || version > best)
    ) {
      best = version;
    }
  }
  return best;
}

export function makeError(
  id: string | null,
  code: ErrorCodeType,
  message: string,
  reason?: SendBlockReasonType
): ResponseType {
  return {
    id,
    error: reason === undefined ? { code, message } : { code, message, reason },
  };
}
