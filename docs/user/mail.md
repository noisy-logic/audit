# Mail

Mail reads and sends mail from mailboxes you already have, over IMAP and SMTP. It is a component:
the workspace owner installs it under **Admin → Components**, and then everyone sees **Mail** in
the sidebar, with the number of unread messages in their inboxes.

Your mail is private. Each person connects their own accounts, and owners and admins cannot read
anyone's mail.

## Connecting an account

The first time you open Mail it asks you to connect an account.

1. Enter your address and password. For common providers (Gmail, Outlook.com, Yahoo, AOL, iCloud,
   Fastmail, Zoho, GMX, WEB.DE, mailbox.org, Posteo, Yandex, and custom domains hosted by them) the
   servers are filled in for you.
2. If your domain publishes its servers in DNS, Mail shows them and asks you to confirm before your
   password is sent to them: DNS answers can be forged on the way.
3. Otherwise enter the servers yourself: the incoming (IMAP) and outgoing (SMTP) server names, and
   the user name if it is not your address. Your provider's help pages list them.

Mail tests the connection before saving the account, and says what went wrong: a refused password,
a server that cannot be reached, a certificate that does not match, or a server name that points to
a private network.

Only encrypted connections are used: IMAP on port 993 or 143, SMTP on 465 or 587. Your password is
kept encrypted on the workspace's server and only sent to your mail servers.

### Providers that need an app password, or cannot be connected

- **Gmail** refuses your account password: create an
  [app password](https://support.google.com/accounts/answer/185833) (it needs two-step verification)
  and use that. **Yahoo, AOL, iCloud, Fastmail and Yandex** need an app password too.
- **Microsoft 365, Outlook.com and Hotmail** only accept sign-in with Microsoft (OAuth2), which Mail
  does not support yet. Mail says so instead of trying.

### Your account's settings

Under **Accounts** (also reached from **Settings → Mail**, which sets how the list reads) you can
change, for each account:

- your name as people see it, and a signature added under new messages and replies;
- whether pictures from the internet load always or only when you ask;
- the servers and password. Using another server needs the password again.

**Remove account** deletes Mail's copy of that account's mail, its drafts and the saved password
from the workspace. Nothing changes in your mailbox at your provider, and you can connect it again.

## Reading

The left pane lists your folders with their unread counts: Inbox, Drafts, Sent, Archive, Spam and
Trash, then your own. Above them are **All inboxes** when you have more than one account, and
**Outbox**: messages written here that have not left yet. An account's **Drafts** is the folder on
your mail server. Under each account you see when it was last checked, or why it cannot connect.

The list shows conversations (or single messages, under **View options**), with unread, starred and
attachment marks. New mail appears as it arrives. The address keeps the account, the folder, the open
conversation and the search, so Back, a reload or a link you share lands on the same place.

Open a message to read it beside the list, or in its place (**View options → Reading pane → Off**).
On a phone, Mail shows one pane at a time, and **Select all** appears once you pick a message by its
box. In a conversation, older messages are folded; click one to open it. Quoted text is folded too,
behind **Show quoted text**.

- **Pictures** from the internet are hidden until you choose **Load pictures**, because loading them
  can tell the sender you opened the message. They are fetched by the workspace's server, never by
  your browser. For senders whose domain signed the message, you can choose to always load them.
- **Links** open in a new tab. The address a link really opens is shown when you point at it or tab
  to it, with a warning when the link's text names a different site.
- **Attachments** download from the list under the message; pictures can be previewed.
- In dark mode, messages are shown with darkened colours; **Original colours** shows them as sent.

### Actions

Archive, delete, move, mark as read or unread, star and report spam from the toolbar, from the
checkboxes for several messages at once, or with the keyboard. The change shows at once and is then
made on your server. Archive, move, delete and spam can be undone from the message that confirms
them. If your server refuses a change, or cannot be reached, Mail puts things back as they were and
tells you.

Some servers cannot remove a single message for good. For those, the account page says that a
deleted message stays on the server, marked, until another mail app removes it.

### Searching

Type in **Search mail** and press Enter. These operators narrow the search:

| Operator                                | Finds                                                  |
| --------------------------------------- | ------------------------------------------------------ |
| `from:ana`                              | mail from a sender                                     |
| `to:ana`                                | mail to, or copied to, someone                         |
| `subject:invoice`                       | words in the subject                                   |
| `has:attachment`                        | messages with attachments                              |
| `is:unread`, `is:read`, `is:starred`    | by state                                               |
| `in:inbox`, `in:sent`, `in:archive`, …  | in a folder: inbox, sent, drafts, archive, trash, junk |
| `after:2026-01-31`, `before:2026-12-01` | on or after a day, before a day                        |
| `"exact words"`                         | these words together                                   |

Mail also appears in the app's palette (`Ctrl+K`): type a few words and your own mail is listed under
**Mail**; a result opens the message in its conversation. Nobody else's mail is ever searched.

## Writing

**New message** (or `c`) opens a window at the bottom of the page; **Open as a page** gives it the
whole page, which is how it always opens on a phone. Reply, reply all and forward start from the
message you are reading; a forward carries its attachments.

- Recipients are suggested from people you have written with. Paste several addresses at once,
  separated by commas.
- Messages are plain text: the app's editor writes the app's own document, which other mail
  programs cannot read, so Mail keeps to text every client shows the same.
- Your draft is saved as you type; the composer says **Saved**, or that it is trying again. Mail
  warns you before you leave the page with changes not yet saved.
- Attachments show their upload progress. A message can carry 25 MB of attachments in all.
- After **Send** you have ten seconds to **Undo**; the message then opens again.

If a message cannot be sent, it waits in **Outbox**:

- **Not sent**: Mail tried several times. Open it to see why, fix the recipients or the account, and
  send it again.
- **Check Sent**: the connection dropped right after your server received the message, so Mail
  cannot tell whether it went out, and does not send it again by itself. Look in your Sent folder or
  ask a recipient; send it again only if it is not there.

You are notified about both, and about recipients your server refused.

## Keyboard

Anywhere in the app, `g m` opens Mail, and the palette has **New mail message** and **Go to Mail**.

In Mail, shortcuts work while the list or a message has focus, never while you type. Press `?` to
see them.

| Key   | Does                   |
| ----- | ---------------------- |
| `j`   | next message (or `↓`)  |
| `k`   | previous message (`↑`) |
| `o`   | open                   |
| `e`   | archive                |
| `#`   | delete                 |
| `r`   | reply                  |
| `a`   | reply all              |
| `f`   | forward                |
| `c`   | compose                |
| `s`   | star or unstar         |
| `u`   | mark as read or unread |
| `x`   | select                 |
| `/`   | search                 |
| `?`   | list of shortcuts      |
| `Esc` | close the message      |

In the composer, `Ctrl+Enter` (`⌘+Enter` on a Mac) sends.

## Known limits

- Sign-in with OAuth2 is not supported, so Microsoft 365, Outlook.com and Hotmail accounts cannot be
  connected.
- Messages are written as plain text; there is no formatting.
- Recipient suggestions come from your own mail; workspace members are not suggested yet.
- The first sync fetches the newest 300 messages of each folder; **Load older mail from the server**
  at the end of a folder fetches more.
- A message cannot yet be turned into a task or a doc, or linked to one: components cannot create
  or link workspace content from the browser yet.
