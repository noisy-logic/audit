# Chat

Chat is under **Chat** in the sidebar, with the number of messages you have not read yet, kept
current on every page as messages come and as you read them elsewhere. The
conversation list holds **Threads** (the threads you
follow) and **Saved** (messages you saved), then your starred conversations, channels and direct
messages. Each row shows unread and mention counts, a mark when you left a draft there, and a mark
when it is muted. Right-click a row (or press Shift+F10) for its actions. On a phone the list is
the Chat page itself, and a conversation opens as a page with Back.

## Channels

| Kind                 | Who can see it        | Who can create                                        |
| -------------------- | --------------------- | ----------------------------------------------------- |
| Public               | All workspace members | Owners, admins, members with `channels.create_public` |
| Private              | Members only          | Anyone except guests                                  |
| Direct message       | Two people            | Anyone                                                |
| Group direct message | Up to 8 people        | Anyone                                                |

**New channel** offers public and private channels. Browse public channels to read one before you
join it. Start a direct or group conversation from **New direct message** or from a person.
Channels have roles `member` and `manager`. Managers can delete messages written by others and
manage the channel.

The header of a conversation shows its name and topic, the member count and **Pinned**. The member
count and Pinned open the details beside the conversation: **About** (name, topic, notifications,
mute, star, leave, archive), **Members** (add and remove people) and **Pinned**. Star a conversation
from the star beside its name at the top, or from its menu, to keep it at the top of the list.

## Messages

- Enter sends; Shift+Enter starts a new line, list item or code line. Write with Markdown: lists,
  checklists, quotes, code (` ``` ` then a space), **bold**, _italic_, `~~strike~~`, `` `code` ``
  and `[links](https://…)` turn into formatting as you type.
- What you were writing is kept per conversation and per thread until you send it. Signing out
  asks before it throws unsent drafts away.
- Attach files with the paper clip, by pasting, or by dropping them anywhere on the conversation.
  File size follows the workspace upload limit (default 50 MB).
- Edit your own messages; in an empty composer, Arrow Up edits your last one. Enter saves, Escape
  cancels. Deleting leaves a tombstone: the text is removed, reactions, pins and saved flags are
  cleared, and mentions are removed.
- Up to 32 different emoji reactions per message; select an emoji again to remove yours.
- A link to an outside site that a link provider recognises gets a preview card under the
  message, a moment after the message comes into view.
- **Pin** a message to the channel. **Save** a message for yourself. **Copy link** gives an address
  that opens the conversation at that message and lights it up.
- **Create task** makes a task from a message in the project and board you pick. Deleted messages
  cannot be turned into tasks.
- A message you send while offline waits and sends itself when the connection is back. One that
  could not be sent says **Not sent**, with **Send again** and **Discard**.
- You see who is typing under the conversation.

## Reading back

The conversation opens at your newest unread message, with a **New** line above it, or at the
newest message. Scroll, Page Up or Home to read back: older messages load as you get near them and
what you are reading stays in place. While you read back, new messages do not move the view; the
**Jump to newest** button counts them. End, or that button, goes back to the newest message.

From the keyboard, Tab into the conversation, then use Arrow Up and Arrow Down to go from one
message to the next; Tab reaches the message's reactions, **Reply** and **More actions** (also
Shift+F10 or the context menu key). Screen readers hear new messages from others once, politely;
while you are typing they wait and are read together when you pause.

## Threads

**Reply** opens the thread beside the conversation (on a phone, as its own page). A thread loads
its newest 50 replies; **Show earlier replies** loads the ones before. Replying follows the thread;
**Follow** and **Following** change that. **Make a doc of this thread** turns a channel thread into
a document; threads in direct and group conversations cannot become docs. Escape closes the thread
and puts you back on the message you opened it from.

## Notifications

Each channel has a notification level for you:

- `mentions` (default when you join): you are notified of mentions.
- `all`: every new message and reply.
- `none`: no notifications.

Mute a channel until a time to silence it temporarily. Direct messages and thread replies follow the
same level.

## Retention

Workspace admins can set a message retention period. When set, messages older than the cutoff are
purged once a day. Pinned messages are kept. The default is to keep messages forever.

## Admin access

Owners and admins can open a private channel read-only from **Admin → Members**: a member's menu
has **Open private channel**. The page says access is logged, and the access is recorded in the
audit trail.

Owners and admins cannot read direct messages or group direct messages they are not part of.
