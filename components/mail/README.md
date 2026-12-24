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

## Developing

`bun packages/component-sdk/src/build.ts components/mail` builds the package `components/dist/mail-<version>.zip`.

The tests (`bun test components/mail`) run against
[hoodiecrow-imap](https://github.com/postalsys/hoodiecrow-imap) and nodemailer's
[smtp-server](https://github.com/nodemailer/smtp-server) on loopback, with a test certificate for
`*.mail.test`, and a fresh Postgres database for each test. They need the dev Postgres and no other
network. `test/server.test.ts` builds the package and runs it inside the real server; its entry
passes `createMailServer` a test DNS table and dialler, which the package's own entry never does.
