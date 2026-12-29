# Mail

A mail client for mailboxes people already have. Each person connects their own IMAP and SMTP
accounts; their mail is private to them. Owners and admins have no way to read it: every route
checks that the account, message, attachment or draft belongs to the person asking, and answers
404 otherwise.

## Connecting an account

Enter the address and password. Settings for common providers (Gmail, Outlook.com, Yahoo, AOL,
iCloud, Fastmail, Zoho, GMX, WEB.DE, mailbox.org, Posteo, Yandex) are filled in from the domain,
from the domain's MX records for custom domains at those providers, or from RFC 6186 SRV records.
Anything else needs the server names. Servers found only through SRV records are shown for you to
confirm before the password is sent to them, since DNS answers are not authenticated.

The connection is tested before the account is saved. The password is kept encrypted in the
component's secrets and never stored in its tables, written to logs or sent back.

Only encrypted connections are made: IMAP on port 993 (TLS) or 143 (STARTTLS), SMTP on 465 (TLS)
or 587 (STARTTLS). Server names that point at private, loopback or link-local addresses are
refused. Changing an account's servers needs the password again.

When an account cannot connect, it shows why. A server that cannot be reached (or a name that does
not resolve for now) is tried again on its own; a refused password, certificate or address is
tried again only every few hours, until you change the account.

### Providers that need more than a password

Authentication is by password or app password only for now; sign-in with OAuth2 is not supported
yet. So:

- **Microsoft 365, Outlook.com and Hotmail** no longer accept passwords for IMAP and SMTP and will
  not work.
- **Gmail** works only with an [app password](https://support.google.com/accounts/answer/185833),
  which needs two-step verification. The account password is refused.
- **Yahoo, AOL, iCloud, Fastmail and Yandex** need an app password too.

## What it does

- Syncs every folder and its role (Inbox, Sent, Drafts, Trash, Junk, Archive). The first sync
  fetches the newest 300 messages of each folder; older ones load on request. New mail in the
  inbox arrives through IDLE, and every account is checked every five minutes as well.
- Groups messages into conversations by References and In-Reply-To, and replies without them by
  subject.
- Shows HTML mail sanitised on the server, in a sandboxed frame. Remote images are blocked until
  you choose to load them; they are then fetched by the server, never by your browser.
- Sends through your SMTP server, with a ten-second window to undo, and files the message in Sent
  when the provider does not. A temporary failure is retried for a while; then the message is
  marked failed and you are told. When the connection drops after the server had the whole
  message, it is marked "may not have been sent" and not sent again unless you send it yourself.
  The same happens when the app stops in the middle of a send and Mail cannot tell from your Sent
  folder whether the message left (always so when Mail itself files Sent copies). A send that
  takes longer than 90 seconds is ended. Recipients the server refused are listed on the message.
- Marks messages read or unread, starred, archived, moved, deleted or as spam, at once on the page
  and then on the server. When the server disagrees, the server wins. Some servers (those without
  UIDPLUS) can only mark a message deleted: it stays on the server, marked, until another mail app
  removes it. The account says so, and so does the answer to the deletion.
- Searches stored mail, also from the app's search.
- Notifies about new inbox mail, folded per account.

## The pages

Mail adds a navigation entry with the unread count of every inbox (`badges` in `src/web.tsx`), the
palette commands "New mail message" and "Go to Mail" (`g m`), a settings panel for the person and
four pages, drawn in Solid with the app's kit (`src/web/pages.tsx`): the mail page (`/x/mail`,
folders, list and reading pane, `screen.tsx`), a conversation by link (`/thread/<id>`, where
notifications and search lead; it opens on the mail page), a message being written
(`/compose/<id>`) and the accounts (`/accounts`), where a first visit starts. The mail page keeps
the account, folder, conversation and search in its address (`?folder=…&thread=…&q=…`). Each page
and the Spanish and Portuguese texts load only when first used; the entry is under 1 KB.

The drawing sits on plain modules written against a small host (`host.ts`: Mail's routes, the
reader's language, notices and live updates): the API client and its queries, starting and undoing
a message (`compose-flow.ts`), the composer's rules (`composer.ts`), message actions
(`actions.ts`), live updates and view preferences (`live.ts`: a new message patches a list from
its first page, never fetching again the pages scrolled through), the message frame (`frame.ts`),
recipient fields (`recipients.ts`), the list model (`model.ts`), formatting and the English, Spanish
and Portuguese texts. The list is virtual with fixed row heights, so thousands of conversations
scroll without measuring.

- **Plain text.** Messages are written as plain text. The server sends a draft's `html` as it is
  given, replies quote the original as text, and a plain message reads the same in every client, so
  the composer offers no formatting. The app's rich text editor (`context.richText`) is not used:
  it yields the app's own document, which no mail server or client reads.
- **Message bodies** are only shown in an `<iframe sandbox>` loaded from
  `/messages/:id/document`, never `srcdoc` or HTML put into the page. The route grants
  `allow-same-origin` only to a same-origin frame request, and scripts stay off by both the sandbox
  and the document's policy. The page reads the document's height to fit the frame, the address of a
  link under the pointer or focus (shown below the message, with a warning when the link's text
  names another site), folds `.mail-quote` blocks and trailing `>` lines, and darkens the document
  with a colour filter in dark mode. It never copies the document's HTML into the app.
- **Actions** change every cached list and message at once, then post to `/messages/actions`. A
  refused request or a dropped connection puts the cached state back and says so; a refusal the
  server reports later (`refused` in `mail.folders`) is announced too. Archive, move, delete and spam
  offer an undo that moves the messages back.
- **Live updates** come from the `mail.accounts`, `mail.folders` and `mail.drafts` topics: the page
  refetches what changed. New mail above the rows in view keeps the scroll position, with a button to
  jump to it, so nothing moves under the reader.

## Developing

`bun packages/component-sdk/src/build.ts components/mail` builds the package `components/dist/mail-<version>.zip`.

The tests (`bun test components/mail`) run against
[hoodiecrow-imap](https://github.com/postalsys/hoodiecrow-imap) and nodemailer's
[smtp-server](https://github.com/nodemailer/smtp-server) on loopback, with a test certificate for
`*.mail.test`, and a fresh Postgres database for each test. They need the dev Postgres and no other
network. `test/server.test.ts` builds the package and runs it inside the real server; its entry
passes `createMailServer` a test DNS table and dialler, which the package's own entry never does.

The browser modules' tests (`test/web`) use a stand-in host. The end-to-end
spec `apps/web/e2e/mail.e2e.ts` installs Mail in the running app and uses it against IMAP and SMTP
servers the spec runs on loopback. `bun run e2e` builds that run's package with the same seam as
`test/server.test.ts` (`buildMail` in `scripts/e2e.ts`); no shipped package has it.
