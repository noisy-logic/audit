# Security model

This page describes what audit enforces today. Items marked **not implemented** are known gaps.

## Authorization

Every request is checked against the person's workspace permissions and, for resources, a resource
role.

**Workspace roles** (built-in roles): `owner`, `admin`, `member`, `guest`.

**Resource roles** (ordered): `viewer` < `commenter` < `editor` < `manager`. Team roles are `member`
or `lead`.

Actions map to the minimum resource role:

| Actions                                  | Minimum role |
| ---------------------------------------- | ------------ |
| read                                     | viewer       |
| comment, react, reply, post              | commenter    |
| create, update, move, delete own         | editor       |
| delete, archive, settings, manage access | manager      |

### Permissions and roles

Workspace rights are **permissions**: core's (below) and those a component brings, named
`<component>:<name>`. Each permission applies either to the whole workspace (`workspace`) or also to
single projects (`project`), and says whether a role may hold it (`grantable`).

A person holds the permissions their built-in role holds by default, plus those of every **role**
assigned to them or to one of their teams. Roles only add rights; nothing removes one. A role is a
set of permissions:

- **Built-in roles** are the workspace roles. They are read-only; their permissions are the defaults
  below.
- **Component roles** come with a component and hold only that component's permissions.
- **Custom roles** are made by the owner or an admin (`roles.manage`).

A role is assigned to a person or a team, workspace-wide or on one project. A role on one project
gives only its `project` permissions, and only on that project; a role holding a `workspace`
permission cannot be assigned on a project. Workspace checks (`requireCapability`) read workspace-wide
rights only.

Default permissions of the built-in roles (an upgraded workspace keeps exactly what it had):

| Permission                                                                                                | owner | admin | member                           | guest | In a role |
| --------------------------------------------------------------------------------------------------------- | ----- | ----- | -------------------------------- | ----- | --------- |
| `workspace.settings`, `members.manage`, `ai.configure`, `private.read`, `access.override`, `roles.manage` | yes   | yes   | no                               | no    | never     |
| `invites.manage`, `teams.manage`, `trail.read`                                                            | yes   | yes   | no                               | no    | yes       |
| `invites.create`                                                                                          | yes   | yes   | only if `membersCanInvite` is on | no    | yes       |
| `projects.create`, `channels.create_public`                                                               | yes   | yes   | yes                              | no    | yes       |
| `workspace.transfer`, `workspace.delete`, `members.delete`, `components.manage`                           | yes   | no    | no                               | no    | never     |

The owner holds every permission, a component's too. Whoever holds `invites.manage` invites whatever
`membersCanInvite` says.

**Never in a role:** member management, private reads, access overrides, workspace settings, AI
configuration, role management, components, every `workspace.*` and `auth.*` permission. Only the
built-in roles hold them, so no custom or component role can make someone an admin in all but name.

**Nobody gives what they do not hold:**

- Making or editing a role (assigned or not): you hold every permission you put in.
- Assigning a role: you hold every permission it gives, where it gives it (workspace-wide, or on
  that project).
- Changing someone's built-in role: you hold every permission the new role holds by default.
- Inviting: you hold every permission the invite's role and its teams' roles would give.
- Teams that hold roles: only someone with `roles.manage` who holds those roles adds people to the
  team or invites into it. A team lead alone cannot, though the lead holds them through the team.
- Acting on a person (changing their role, a password reset link, resetting their second factor,
  signing them out everywhere, deactivating or reactivating them): you hold every permission they
  hold. Only the owner manages admins, as before.

**Guests** never hold workspace-wide rights through a role: such an assignment is refused, and one
that reaches a guest through a team is ignored when rights are resolved. Roles on a project work for
guests.

**Components:** a component's permissions and roles are inert while it is not enabled and are
deleted when it is purged, along with their assignments and their place in custom roles. A
component update that would add permissions to one of its roles that is assigned keeps the role as
it was until the owner confirms the change (`POST /api/roles/<id>/confirm`); removing permissions
applies at once. The AI never uses a component's permission.

Rights resolve once per request, in one query. Every change to a role, its permissions or its
assignments is in the audit trail with what was before and after (`role.created`, `role.updated`,
`role.deleted`, `role.assigned`, `role.unassigned`, `role.registered`, `role.update_pending`,
`role.update_confirmed`, `role.removed`, `permission.registered`, `permission.removed`), and closes
the live connections of the people it affects, who reconnect with their new rights.

The workspace 2FA policy `admins` covers the owner, admins and anyone a role gives a core permission
members do not hold by default.

Private channels are visible to their members. Owners and admins can open a private channel
read-only; every such view is recorded in the audit trail (`admin.read_private`) and the page says
so. Direct messages and group direct messages are readable only by their participants: owners and
admins cannot open them, and the admin path answers them like a missing channel. See
[ADR 0003](./decisions/0003-admin-access-to-dms.md).

Search results and AI tool results are filtered by the same visibility rules, in the database query
itself.

Ids inside document content (links, embeds) are not trusted: whoever reads the document gets each
target checked against their own access when it is shown. An embed of something the reader cannot
see answers exactly like one of a missing or deleted target (**Restricted item**), without the
title stored in the document.

Project keys (such as `OPS` in `OPS-42`) are workspace identifiers, unique across the workspace, not
secrets. Creating a project or a channel with a taken key is refused, so a member can learn that a
restricted project with a given key exists by guessing it. The project's name, content and members
stay hidden. Don't put confidential information in a project key.

## Authentication

- Accounts use email and password (Better Auth). Passwords are 10 to 256 characters.
- Optional breached-password check against the Have I Been Pwned range API using k-anonymity; the
  first five hex characters of the password's SHA-1 hash are sent, not the password. If the check cannot complete, the change is refused
  (fails closed). Off by default.
- Two-factor authentication: TOTP (6 digits, 30-second step) and backup codes. Passkeys are supported
  through WebAuthn; the relying-party ID is the host of `AUDIT_URL`.
- Workspace 2FA policy: `off`, `admins`, or `everyone`.
- Sessions: lifetime is the shorter of `sessionDays` (1–365, default 30) and `idleDays` (1–90,
  default 7), enforced on each request.
- Rate limits: sign-in, 2FA verification and password reset allow 5 attempts per 60 seconds. Join and
  signup have application limits (join 20 per 10 minutes; signup 10 per 60 minutes). Responses are
  `429` with `retryAfterSeconds`.
  Password reset requests are also limited per email address to 3 per hour, whatever the address
  case, so one account cannot be flooded from many addresses.
  Failed sign-ins lock an account out per client address: after 5 failures from one address, that
  address waits 30 seconds, doubling up to 15 minutes. Failures against one account from all
  addresses together lock it after 50, except from addresses that signed in to it successfully
  before, so guessing spread over many addresses is throttled while the owner keeps access.
- Session cookies are `httpOnly`, `sameSite=lax`, and `secure` over HTTPS. The cookie holds a JWT
  signed with `AUDIT_SECRET_KEY` ([better-auth-scjwt](https://github.com/dark1zinn/better-auth-scjwt))
  that names a session stored in the database. The stored session decides on every request, so
  revoking it signs the browser out at once.
- A session cookie is bound to the browser that signed in: to its network (the first 24 bits of an
  IPv4 address, 48 of an IPv6 one) and its user agent. Moving to another network or updating the
  browser keeps the session, and the cookie is re-issued for the new value. When both change at once
  the request is refused, so a cookie copied to another device does not work there. This limits a
  stolen cookie; it does not stop someone who also copies the user agent. Behind a reverse proxy, the
  network is only the browser's own when `TRUST_PROXY` is set correctly.
- Password reset links and invite tokens are single-use secrets. Reset links expire after 24 hours.
  Invite tokens are stored hashed and shown once. Invites default to 7 days.
- Deactivating a member and resetting 2FA revoke that member's sessions.

## Signup

Signup is **closed** by default. The admin can open it to specific email domains. A new account from
signup is a `member`. Invited accounts take the role on the invite (`member` or `guest`).

## Secrets at rest

- `AUDIT_SECRET_KEY` derives keys with HKDF. AI provider API keys and generated VAPID private keys are
  sealed with AES-256-GCM. Only the last four characters of an AI key are shown.
- Calendar subscription tokens are stored as SHA-256 hashes.
- `audit rotate-secret` reseals AI keys, VAPID keys, the trail HMAC key, and the TOTP secrets and
  backup codes of two-factor enrolments under a new secret, in one transaction. It reads the previous
  secret from `AUDIT_PREVIOUS_SECRET_KEY` or the first line on stdin, never from its arguments.
  Changing the secret signs everyone out.
- The CLI never puts a secret on a command line, which other local users can read: `pg_dump` and
  `pg_restore` get the database password through `PGPASSWORD`.

## Audit trail

- Security-relevant and data-changing actions are written to `trail_events`. Each row carries an
  HMAC-SHA256 keyed by a trail key, stored sealed under `AUDIT_SECRET_KEY`. Rows written before
  that key existed keep their unkeyed SHA-256 and are verified as such.
- Database triggers reject updates and truncation of trail rows, and reject deletes except during a
  purge. `DATABASE_URL` is the app login (`audit_app`), which cannot delete trail rows. Only the
  `trail_purge` function, which enforces the retention cutoff, deletes rows, and each purge is
  itself recorded (`trail.purged`).
- Retention is `trailRetentionDays` (30–3650, default 365).
- `audit trail verify` recomputes the chain with the trail key. Entries are chained after their
  command commits, in commit order, so a command never waits on the chain. An entry that is not
  chained yet is reported as pending; one left unchained for more than 60 seconds makes verify
  fail. With `--head <chainPos>:<hash>` it also checks that the trail still contains that entry,
  which catches removed tail rows. Backups record the trail head, and restore refuses a backup
  whose trail does not contain it. A login with the owner role can still rewrite the database;
  the head held outside the database (in the manifest) is what detects that.

## HTTP hardening

Responses from the web app carry:

- `Content-Security-Policy`: `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`
- `X-Content-Type-Options: nosniff`
- `Referrer-Policy: strict-origin-when-cross-origin`
- `Strict-Transport-Security: max-age=31536000; includeSubDomains`, only when `AUDIT_URL` starts
  with `https://`

Downloaded files are served with `Content-Security-Policy: sandbox; default-src 'none'`.

Client IP handling: the server sets `x-audit-client-ip` itself. A value sent by the client is
removed. The forwarded header is trusted only when `TRUST_PROXY=true`.

HSTS is never sent when `AUDIT_URL` is plain `http://`. Set `HSTS=false` to turn it off when your
reverse proxy already sets the header, or when another host under the same domain must stay
reachable over plain HTTP (`includeSubDomains` makes browsers refuse HTTP on every subdomain for a
year after a visit).

## Components

Components extend the workspace and run **inside the server with its full rights**: an installed
component can read and change every table, read the server's secrets and environment, and contact
any host. There is no sandbox; the permissions a manifest lists are not enforced. See
[0004](./decisions/0004-components.md). Around that trust decision:

- Only the workspace owner (`components.manage`) installs, updates, enables, disables, uninstalls
  and purges components, and confirms installing, updating and enabling with their password again
  (an authenticator code only for an account without a password). Confirmations are checked one
  at a time; after 10 refusals within 15 minutes no credential is checked at all, and each refusal
  is recorded as `component.confirmation_failed`.
- A component's request bodies are capped (10 MiB for its routes unless a route asks for more, up
  to 100 MiB; 1 MiB for hooks), and its database statements and transactions time out, so a
  member or a stranger cannot make it buffer without bound or hold the app's connections.
- Uploading packages is off unless `COMPONENT_UPLOADS=true`. A package is refused when it is over
  25 MB packed or 100 MB unpacked, holds an absolute path, a `..` segment, a symbolic link or an
  encrypted entry, or carries a manifest the server does not accept. The stored package's SHA-256
  is checked again before it is unpacked.
- Each component's tables live in its own schema; the app login gets data rights on it through
  grants, and migrations run as the owner login. Its search path is set per transaction, so it
  never stays on a connection the app reuses.
- Component secrets are sealed under `AUDIT_SECRET_KEY` with a key per component, and
  `audit rotate-secret` re-seals them.
- `/api/components/<id>/…` needs a session and passes the origin check like every API route.
  `/hooks/<id>/…` needs neither, and is the only route exempt from the origin check: the
  component must verify the caller.
- A component's web bundle and stylesheet are served from the app's origin to signed-in members
  only, with `nosniff`, at a versioned URL. Enabled components may add `https:`/`wss:` origins
  without a wildcard for every host to `connect-src`, `img-src`, `media-src` and `frame-src`, and
  allow `camera`, `microphone` or `display-capture` for the app's own pages. `script-src` never
  changes.
- Every lifecycle step is recorded in the audit trail, and entries a component writes are named
  `component.<id>.<action>`.

## Rich text and exports

- Every rich-text write (documents, task and event descriptions, chat, comments) is sanitised on
  the server. Raw HTML and unknown node types are refused. Links with unsafe schemes are kept as
  text without the link. Images are kept only when they point at an uploaded file (`/files/<id>`).
  Documents allow 1 MiB and 20,000 nodes; messages and comments allow 256,000 characters and
  5,000 nodes.
- A comment anchor is limited to 4,096 characters.
- Titles of linked or mentioned items follow the reader's access, as chips do. Search text,
  snippets, backlink snippets, heading lists and AI retrieval are written once for every reader,
  so they keep only the names of people and teams and, in a backlink snippet, the target's own
  title. Rich text the server returns (descriptions, comments, messages, previews, embeds) and
  every export show links and mentions of items the reader cannot see without a title (exports
  write "Restricted item"). A writer never supplies such a title: an edit keeps the title and alias
  only of links the previous version of the same text had, and any other link to an item the writer
  cannot see (a guessed id) is stored as "Restricted item". Copies the server makes (a thread
  turned into a document, a version restore, a message turned into a task) are written that way
  for the person acting. Limit: a
  document open in the editor receives its shared editing state as stored, so the titles its
  links were written with reach every reader of that document. Masking them per reader would
  change the stored document format.
- After an upgrade the server rebuilds search text, references and assistant chunks once in the
  background, documents in the trash included; until that finishes, search shows results without
  snippets. A row that cannot be rebuilt is logged and left as it was while the rest goes on; the
  rebuild runs again later when the failure may pass (a database error) and retries remain.
  Restoring a deleted project derives its documents, tasks, messages and events again.
- The workspace export is `POST /api/admin/export`. A GET request is refused, so a cross-site link
  cannot start an export with the admin's cookies.

## AI data handling

When AI is enabled, text needed for a request is sent to the configured provider: the conversation,
tool results the user can already see, and embedding chunks of indexed items. Each feature is off
until an admin enables it. Write actions from the assistant become proposals that a user must
approve; they run with that user's permissions. See the [AI assistant guide](/user/assistant).

**Known gap:** outbound requests to an AI provider `baseUrl` and to `SMTP_URL` are not restricted by
host or address. Only trusted administrators should set them.

### Generated answers

Generated blocks are model output and may repeat text other people wrote, so they are treated as
hostile:

- The program is parsed, never evaluated as code. Only the components of the shared library render;
  queries, mutations, variables, expressions, `@Run`, `@Set`, `@Reset` and stored-message markers
  make the block fall back to its text version. Size, nesting, reference cycles and the number of
  rows, points and items are bounded.
- Buttons can only send a visible message as the person (on click, never on their own), open an
  `https`, `http` or workspace link (no `javascript:`, `data:`, protocol-relative or credentialed
  URLs; other sites open in a new tab with `noopener noreferrer` and show their host), or copy
  text. There are no images, and the content security policy already limits the page to requests
  to its own origin.
- Markdown in blocks goes through the same renderer and link checks as every other AI reply; links
  to items load with the reader's own access.
- Text that leaves an answer (tool arguments for proposals, copies, inserts, exports, history sent
  to the model with the feature off) is the plain-Markdown text version.
- No request goes to OpenUI or any other third party: only `@openuidev/react-lang` and
  `@openuidev/lang-core` are used, their install script is not run (they are not trusted
  dependencies), `OPENUI_TELEMETRY_DISABLED=1` and `DO_NOT_TRACK=1` are set in the image, CI and the
  dev shell and forced by the server at start, and the devtools widget is replaced by an empty
  module in every build.

## Reporting

Report vulnerabilities to the repository maintainers privately before public disclosure.
