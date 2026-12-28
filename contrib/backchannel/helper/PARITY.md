# Parity with Signal Desktop

Standing rule (Mike, 2026-10-13): the Backchannel page does everything Signal
Desktop does, and keeps up as Signal adds features. This is the list. Each
built item has a decision (Fn) in
[docs/external-client-decisions.md](../../../docs/external-client-decisions.md).

Status: **done**, **partial**, **missing**, or **different** (on purpose).
A weekly check compares new Signal releases against this list and adds
what they bring.

Last reviewed: 2026-12-28, against Signal 8.42.0-alpha.1 in fork main (no upstream commits since 2026-12-17; F81 built the safety number view). Earlier, 2026-12-21: New in 8.42: a 12-hour / 24-hour time format setting (F77, page setting), a group sender's name opens your 1:1 chat with them (F77), hover buttons hidden in select mode (the page already did), no links inside spoilers or mentions, mixed skin-tone emoji; the rest is fixes. 8.41: admins can remove a member and delete the group's messages on their device ("super remove"), and end a group and delete it for everyone; both are behind Signal's remote flags (desktop.groupSuperRemove.send, desktop.groupTerminate.send), so Signal Desktop doesn't offer them yet. The rest of 8.41 is bug fixes, "You're no longer a member" banners (the page already says so) and a Sticker Manager "Hidden sticker packs" list (behind the 8.40 flag). Earlier: New in 8.40: Alt+arrow switches chats even with a message focused, @mentions in the GIF send box, all attachments shown when the first is a GIF, the quoted message highlighted when a group private reply opens it, Leave group hidden once you've left (the page already does this), and linking a new device by QR video (phone-only, stays in Signal). New since 8.38: private replies to group messages (the quote carries the group; F64), Sticker Manager hide for received packs (behind Signal's remote flag), 8.37 release notes are bug fixes only.

## Chat list

| Feature                                              | Status  | Notes  |
| ---------------------------------------------------- | ------- | ------ |
| Chats with photos, previews, times, unread counts    | done    | F1, F3 |
| Pinned chats in Signal's order                       | done    | F3     |
| All / 1:1 / Groups tabs, unread filter               | done    | F3     |
| Your chat folders as the tabs, with unread counts    | done    | F34    |
| Unread filter in folders and search                  | done    | F34    |
| Make, edit and reorder chat folders                  | missing |        |
| Delivery checkmarks on your last message             | done    | F9     |
| Drafts kept per chat                                 | done    |        |
| Filter chats by name                                 | done    |        |
| Archived chats view                                  | done    | F15    |
| Pin, unpin, archive, mute, mark unread from the list | done    | F15    |
| Search messages across chats                         | done    | F17    |
| New chat, find by username or number                 | done    | F20    |
| New group                                            | done    | F20    |
| Message requests (accept, block, delete)             | done    | F15    |
| Resize the chat list                                 | done    | F70: drag, remembered; double-click resets |

## Conversation

| Feature                                                  | Status    | Notes                                                |
| -------------------------------------------------------- | --------- | ---------------------------------------------------- |
| Messages, author names and colors, member labels         | done      | F1                                                   |
| Reactions, who reacted                                   | done      | F1, viewer                                           |
| Quoted replies with thumbnails, jump to the original     | done      | F1, F13, F25                                         |
| Edit and delete (for me, for everyone)                   | done      | F3                                                   |
| Photos, videos, GIFs, files, voice notes (play)          | done      | F2                                                   |
| Viewer: arrows, keys, swipe, thumbnail strip             | different | F30: one message, by choice; Signal pages the chat   |
| Long messages                                            | done      |                                                      |
| Polls (vote, end, create, send to many chats)            | done      | F6                                                   |
| Stickers (view and send)                                 | done      | F10                                                  |
| Sticker manager (add, remove, hide received packs)       | done      | F65: ⚙ in the sticker picker; Hide only while Signal's remote flag is on |
| Sticker favorites                                        | done      | F61: Favorites tab; right-click a sticker or a sticker message's menu; shown only while Signal's remote flag is on |
| Link previews (view)                                     | done      |                                                      |
| Mark read as you read, clears "mark as unread"           | done      | F13                                                  |
| Unread line, jump-to-newest button with count            | done      | F18                                                  |
| Typing indicators (see them)                             | done      | F14                                                  |
| Disappearing messages (expire on time)                   | done      |                                                      |
| View-once media                                          | missing   |                                                      |
| Contact cards (view)                                     | done      | F41: numbers, emails, addresses, Message             |
| Payments, gift badges                                    | missing   |                                                      |
| Message details (per-recipient delivery)                 | done      | F67: Info in the message menu                        |
| Edit history                                             | done      | F39                                                  |
| Chat header: details, members, safety number             | done      | F16: details and members; F81: safety number         |
| Contact card from a group member's photo or name         | done      | F23: About and Message; F77: the name opens the 1:1 chat (8.42) |
| Reply privately to a group message                       | done      | F23 (before Signal had it), F64: the quote names the group, from any device |
| 8.41: remove a member and delete their copy (super remove) | waiting | behind Signal's remote flag; build when Signal turns it on |
| 8.41: end a group and delete it for everyone             | waiting | behind Signal's remote flag; build when Signal turns it on |
| Per-chat settings: timer, mute, block, colors, nickname  | partial   | F15, F46: timer, mute, block, nickname; colors missing |
| Media, files, audio and links gallery                    | done      | F31: viewer steps within one message                 |
| Search inside a chat                                     | done      | F17                                                  |
| Group management (add/remove, admins, link, name, photo) | done      | F21: also requests, invites, permissions, leave      |
| Poll-ended and other system notices                      | partial   |                                                      |
| Stories (view, post, reply)                              | missing   |                                                      |
| Calls (voice, video, group, call links)                  | missing   | needs a microphone and camera path into Signal       |

## Composer

| Feature                                            | Status    | Notes                                        |
| -------------------------------------------------- | --------- | -------------------------------------------- |
| Text, @mentions                                    | done      | F7                                           |
| Bold, italic, strikethrough, monospace, spoiler    | done      | F8                                           |
| Emoji picker with skin tones                       | done      | F5, F11                                      |
| Attach files, paste and drop images                | done      | F4                                           |
| Forward to any number of chats                     | different | F4: no limit of five                         |
| Select several messages; forward or delete them    | done      | F69; plus forward as one message             |
| Forward: edit the text, drop attachments, @mention | different | F32: mentions are beyond Signal              |
| Stickers, also as replies                          | done      | F10, F28                                     |
| Send link previews                                 | done      | F27                                          |
| Scheduled messages                                 | different | F29: Desktop has none; the helper sends them |
| Record voice notes                                 | done      | F19                                          |
| Send contact cards                                 | done      | F41: name, photo, number, as Signal 8.34     |
| GIF search                                         | done      | F54: GIPHY through Signal's proxy            |
| Typing indicators (send them)                      | done      | F14                                          |
| Safety number changed                              | different | F40: accepted by itself, never stops a send  |
| Send view-once media                               | missing   |                                              |
| Sent media quality per message                     | missing   | the setting applies                          |
| 8.40: @mentions in the GIF caption                | done      | a GIF goes into the composer, whose caption takes @mentions |

## Settings

| Feature                                             | Status    | Notes                       |
| --------------------------------------------------- | --------- | --------------------------- |
| Profile: name, about, photo                         | done      | F12                         |
| Username, username link and QR                      | partial   | shown; change it in Signal  |
| Appearance (page theme)                             | done      | F11                         |
| Chat colors and wallpapers                          | missing   |                             |
| Chats, notifications, privacy, data usage           | done      | F11                         |
| Blocked list, block and unblock here               | done      | F12, F38                    |
| Import contacts (and their photos) from the phone   | done      | F36                         |
| Stories on/off                                      | done      | F12                         |
| Notification profiles                               | missing   |                             |
| Language                                            | missing   | the page is English         |
| Linked devices, backups, change number, delete data | different | stay in Signal on the phone |
| Allow sealed sender from anyone (8.37)              | different | only when Desktop is the primary device; Six is linked |
| Window, tray, zoom, spell check, launch at login    | different | no screen on Six            |

## Everywhere

| Feature                                                | Status  | Notes                     |
| ------------------------------------------------------ | ------- | ------------------------- |
| Notifications with Signal's content and sound settings | done    | F11                       |
| Keyboard shortcuts (Signal's list)                     | partial | formatting, Escape, Enter |
| 8.40: Alt+Up/Down switches chats                       | done    | Shift: next unread        |
| Reconnects by itself                                   | done    |                           |
| Release notes / what's new                             | done    | F45                       |
| 8.42: 12-hour / 24-hour time format                    | done    | F77, for the page         |

## Backchannel Android

Mike (2026-11-04): where the page can match Backchannel for Android, it
should. Checked against Android's change list of 2026-11-04 (bc1 to bc9).

| Android feature                                   | Status    | Notes                                                  |
| ------------------------------------------------- | --------- | ------------------------------------------------------ |
| Sticker replies, bold italic, forward a poll      | done      | F28, F8, F6                                            |
| Reply privately, viewer stays in one message      | done      | F23, F30                                               |
| @mentions in forwards, forward to any number      | done      | F32, F4                                                |
| Markdown shortcuts, styled copy and paste         | done      | F33                                                    |
| Full markdown, list helpers, pasted markdown      | done      | F42                                                    |
| Hanging indent in bubbles                         | done      | F42                                                    |
| Typed emoticons become emoji                      | done      | F43: Android's list and timing                         |
| Double-tap (here double-click) to react           | done      | F43                                                    |
| Starred messages                                  | done      | F43: kept by the helper                                |
| One skin tone for every emoji                     | done      | F11                                                    |
| Your own photo for anyone                         | done      | F44: kept by the helper                                |
| What's New after an update                        | done      | F45: all entries since the start, new ones marked      |
| Immich picker                                     | done      | F48: the helper calls Immich; the key stays on the server |
| Reply to one photo of an album                    | done      | F47, F53, F54: with photos, GIFs, files, stickers      |
| Remind me about a message                         | done      | F49: kept by the helper                                |
| Keyword alerts in muted chats                     | done      | F50: on the page only                                  |
| On-device translate                               | done      | F51: browser's own Translator API (Chrome)             |
| On-device voice-note transcription                | skipped   | Mike 2026-11-06: no (would need a model on Six)        |
| Lock a chat                                       | different | the page is behind its own token; no fingerprint here  |
| Link someone to a phone contact                   | different | F46: phone links sync over; on the web, nickname + own photo |
| v14: blur media until tapped, everywhere or per chat | done   | F55: kept by the helper                                |
| v14: delete just the attachment, keep the text    | done      | F55: synced to linked devices                          |
| v14: search inside All media                      | done      | F55                                                    |
| v14: hide or delete contacts                      | done      | F55: Signal's Remove; Delete chat was already there    |
| v14: hide group system messages                   | different | the page never shows them (only real messages cross the bridge) |
| v14: voice note transcript                        | done      | F60: optional speech server in the kit (speaches)      |
| v14: auto-reply                                   | done      | F56: sent by the helper, page closed or not            |
| v14: auto-save received photos and videos, per chat | done    | F56: saved to Immich instead of a phone gallery        |
| v14: send silently                                | done      | F57: shared marker; only Backchannel receivers stay quiet |
| v14: multiple accounts                            | different | each account is its own Signal; a second kit on Six    |
| v14: mute or auto-delete voice notes              | missing   |                                                        |
| v14: keep EXIF, batched notifications, sticker favorite, Android Auto, connection dot | different | phone-only or Signal does it (EXIF is stripped by Signal's own send) |
| Notifications, screenshots, passphrase, push, icon, Photo apps, Open links | different | phone-only |
