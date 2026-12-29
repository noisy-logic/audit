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

| Permission                                                                                | owner | admin | member                           | guest | In a role |
| ----------------------------------------------------------------------------------------- | ----- | ----- | -------------------------------- | ----- | --------- |
| `workspace.settings`, `members.manage`, `private.read`, `access.override`, `roles.manage` | yes   | yes   | no                               | no    | never     |
| `invites.manage`, `teams.manage`, `trail.read`                                            | yes   | yes   | no                               | no    | yes       |
| `invites.create`                                                                          | yes   | yes   | only if `membersCanInvite` is on | no    | yes       |
| `projects.create`, `channels.create_public`                                               | yes   | yes   | yes                              | no    | yes       |
| `workspace.transfer`, `workspace.delete`, `members.delete`, `components.manage`           | yes   | no    | no                               | no    | never     |

The owner holds every permission, a component's too. Whoever holds `invites.manage` invites whatever
`membersCanInvite` says.

**Never in a role:** member management, private reads, access overrides, workspace settings, role
management, components, every `workspace.*` and `auth.*` permission. Only the built-in roles hold
them, so no custom or component role can make someone an admin in all but name. Configuring AI is
the assistant component's permission, `assistant:configure`, which owners and admins hold.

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
applies at once. The assistant, writing for a person, never uses a component's permission.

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

A project's address (its slug, such as `engineering` in `/p/engineering` and `engineering#42`) is
made from its name, so it says what the name says. Only people who may see the project get its
name or slug, in any answer: lists and single items, search, references, embeds, mentions, the
graph, tags, notifications, live events, exports, the component SDK and errors. Someone who may
read a doc, a task or a board of a restricted project without seeing the project itself sees
**Private project** and `#42` instead, and opens the item by its id (`/docs/<id>`, `/t/<id>`). An
old address of a renamed project leads only people who may see it; for anyone else it answers like
an unknown address.

Addresses are unique in the workspace, and creating a project never says that a hidden one has the
name. It takes the next free number instead (`engineering-2`), which hints that some project,
perhaps one you cannot see, already gives that address. Its name, content and members stay hidden.
Don't put confidential information in a project's name if that hint matters.

## Authentication

Exactly one **sign-in provider** is active. A provider only proves who someone is: it hands core an
identity (an issuer, a stable subject, the email it knows and whether it vouches for it, the time a
second factor was used). It never names an account. Core does everything after that, for every
provider: it links the identity to a person, applies limits, writes the audit entries, and issues
its own session and cookie. The built-in provider (Better Auth in the server) is the default.
Three official components can take its place: a company's Better Auth server, a company's
password service and an OpenID Connect identity provider (see
[Provider components](#provider-components) and the [admin guide](./admin/sign-in.md)).

### Sessions

- The session cookie is core's own: `__Host-audit_session` over HTTPS (no other host of the parent
  domain can set or shadow it), `audit_session` over plain HTTP. It is `httpOnly`, `SameSite=Lax`,
  and `Secure` over HTTPS. It holds a random token; the database keeps only its SHA-256. If a
  request carries several cookies of that name, each is tried and only one naming a live session
  counts, so a cookie planted by a sibling host cannot sign someone out or in.
- Every entry point resolves identity from that session alone: HTTP, `/rpc`, `/collab` and files
  (a job a request starts runs as the person that request resolved). The stored row decides on every request: revoking it, deactivating the
  person, a provider switch, `audit rotate-secret` or a restore ends it at once, everywhere.
- Lifetime: a session ends after `idleDays` (1–90, default 7) without use, and `sessionDays` (1–365,
  default 30) after the sign-in, whichever comes first. Use is recorded at most once an hour.
- **Browser binding.** better-auth-scjwt (`dynamic`) bound the built-in provider's cookie to the
  browser; core binds its own session with the same rule. The session stores keyed digests
  (HMAC-SHA-256 under `AUDIT_SECRET_KEY`, 128 bits) of the browser's network (the first 24 bits of
  an IPv4 address, 48 of an IPv6 one) and of its user agent. A request where one of them changed is
  accepted and the session re-bound to it, so moving to another network or updating the browser
  keeps it; one where both changed is refused, and the session stays for its own browser. This
  limits a stolen cookie; it does not stop someone who also copies the user agent. Behind a reverse
  proxy, the network is only the browser's own when `TRUST_PROXY` is set correctly. Like scjwt's,
  the binding moves one signal at a time; unlike it, it lives on the server, so a revoked session
  stays revoked whatever cookie is presented.
- The built-in provider keeps its own Better Auth session, still a JWT bound by scjwt, only for the
  person's own security pages under `/api/auth/builtin/*` (password, second factor, passkeys).
  Those pages need both cookies: core's session, and the provider session that same sign-in
  created (core follows it when enrolment or a changed password replaces it). That cookie alone
  opens nothing else: the sign-in steps never pass it to Better Auth, so a second step always
  needs the first, and core ends it whenever it ends its own, expiry and idle timeout included.
- A provider that can end its own sessions is asked again in the background before
  `revalidate_after`, one call per session at a time. Past it, a request asks inline; sockets check
  the stored row only and close, and the reconnect asks.

### Provider down, recovery

- A provider that is down or not loaded answers `503 AuthUnavailable`, never `401`: sign-in is
  refused without counting against anyone, and existing sessions keep working until
  `revalidate_after`. The same when a proxy, a firewall or a maintenance page answers in the
  provider's place: a session ends, and a password or code counts as wrong, only on the
  provider's own explicit answer.
- **Recovery** happens only from the server. `audit auth recover [--email <owner>]` prints a one-time
  link (valid 15 minutes) that signs the owner into a session limited to the sign-in settings,
  once they press Continue on the page it opens (fetching the link alone, as previews do, uses
  nothing up),
  their own sessions and profile, for at most an hour. It reaches no other API, no socket and no
  file. With `AUTH_PROVIDER=builtin` the server runs in recovery mode: the configured provider is
  not used, every other sign-in answers 503 (sessions are kept for when the mode ends), and only
  that link signs in. Going back to the built-in provider for everyone is a normal switch.
- `audit create-owner` and `audit reset-password` print built-in password links. While another
  provider is active, `create-owner` prints a recovery link instead (the owner links their sign-in
  from there) and `reset-password` refuses.

### Linking an identity to a person

Links are unique on (provider, issuer, subject) and on (provider, issuer, person), so changing the
issuer, tenant or base URL makes every identity new: that is a switch. An identity resolves in
this order:

1. Its link. The provider's email no longer matters: a changed address never re-matches anyone.
2. An existing account with the identity's email. A deactivated account refuses, and nothing else
   is tried. The link is made automatically only when the owner allowed it for this provider
   ("link by verified email", off by default), the provider vouches for the address, the address
   is plain ASCII (lowercasing turns some other letters, such as the Kelvin sign, into ASCII ones),
   and the person holds nothing beyond the member defaults (a custom role can equal an admin's
   rights). It then ends everything that signed in as that account before: the built-in password,
   passkeys, second factor, sessions, reset and feed tokens and push subscriptions. The person and
   the owner are notified and the link is in the audit trail (`auth.account_linked`). This is what
   protects an invited address that someone else claimed first.
3. An active invite to that (verified, ASCII) address, checked as when it is accepted: the account
   is created with no local credential and linked.
4. Refused: an admin links it by hand.

An admin with `members.manage` links or unlinks by hand, under the rules of acting on a person
(holding everything they hold; only the owner for an admin or the owner); someone holding more
than the member defaults also needs a fresh confirmation (`identity.link`). A built-in link always
names the account itself. A link is a way into the account, so one made by anyone but the owner is
only a proposal: it signs nobody in until the person confirms it from their own session
(`POST /api/auth/identities/{id}/confirm`) or the owner confirms it with a fresh confirmation. The
owner's own links need that confirmation up front. The person and the owner are notified of every
link, and people see and remove their own (`/api/auth/identities`). When the person later holds
more than the member defaults (a built-in role, a custom role, a team, ownership), links an admin
made and the owner never confirmed end, with the sessions that came through them. Unlinking ends
the person's sessions. A local `emailVerified` is never trusted: the address counts as proven only
when a provider vouched for it (`email_proven_at`).

### Limits and the audit trail

Core applies the same limits to every provider: per client address (`AUTH_SIGNIN_PER_IP_PER_MINUTE`
for sign-ins and passkeys, 5 per minute for second steps and reset requests) and per account (after
5 failures from one address, that address waits 30 seconds, doubling up to 15 minutes; 50 failures
from all addresses lock the account except from addresses that signed in to it before; 3 reset
requests per hour per address). A wrong code at the second step counts against the account whose
password opened that step, whatever address it comes from: the fifth wrong code locks the account
for every address, the same 30 seconds doubling up to 15 minutes, and a new right password does
not reset the count; only a full sign-in does. Only someone who knows the password can get there,
so nobody else can lock a person out. Core keeps the pending step, and the account it is for,
sealed in its own cookie for 10 minutes, for every provider, together with the auth epoch and the
provider's settings it began under: ending every session, a switch or a settings change ends it
too. A wrong password, an unknown address, a deactivated person and an
identity nobody is linked to all get the same answer, recorded as a failure, also when the
password is right and the provider asks for a second step: core checks the person the provider
names before the step (the password service names them; Better Auth cannot before the step, so
there core goes by the address typed, and its own site answers the same question). Sign-ins, failures, sign-outs, revocations,
resets, links, recovery links and switches are recorded. So is a redirect the provider refuses (a
token that does not check out, another issuer, someone its allow-list leaves out, a callback on
another issuer's path): as a failed sign-in (`auth.sign_in_failed`, naming the provider and
issuer), or for a confirmation or a test as a refused confirmation of the person it belongs to
(`auth.reauthentication_failed`). A session the provider ended there is recorded as the server's
own act when it ends here (`auth.session_ended`).

### Second factor

- The built-in provider has TOTP (6 digits, 30-second step), backup codes and passkeys (WebAuthn;
  the relying-party ID is the host of `AUDIT_URL`).
- The workspace policy (`off`, `admins`, `everyone`) reads whether **this sign-in** used a second
  factor, as the provider reports it: a TOTP or backup code, a passkey that verified the person,
  a password on a device trusted after a second factor, or enrolling one in the session. An old
  enrolment never covers a sign-in that did not use it. Until then, the session reaches only the
  person's own settings.
- A trusted device (the box at the second step) skips that step for 30 days. It stops being
  trusted when the person's second factor is reset, their password is reset or changed, and after
  `audit rotate-secret` (its cookie is signed with the secret key).
- A deactivated person gets the same answer as a wrong password, also when the password is right
  and they have a second factor; deactivation removes their unused reset links.
- A provider that cannot report second factors cannot be switched to while the policy is on,
  unless the owner records that the provider enforces one itself.

### Confirming it is you

Installing, updating or enabling a component, changing the sign-in settings, managing roles,
changing a member's built-in role, transferring ownership and linking need a fresh proof, asked from the active provider only: the
built-in one checks the password (an authenticator code only for an account without one); a
redirect provider signs the person in again; a provider that can do neither is confirmed with a
one-time code from `audit auth reauth-code <email>`. A provider confirms only the person the
session belongs to: a password that opens a second step at a remote server proves whose it is
only with that step's code (Better Auth), or when the service names the same `id` in it (the
password service). The proof (`POST /api/auth/reauthenticate`)
is valid 5 minutes, for one action, in the session that asked, once; it goes in the `Reauth-Proof`
header. A wrong password on the person's own security pages and a refused test sign-in count as
refusals too. After 10 refusals within 15 minutes nothing is checked, on those pages either; each
refusal is recorded (`auth.reauthentication_failed`).

### Switching provider

Only the owner sees and changes the sign-in settings, also from a recovery session, and every
change needs a confirmation. Saving makes a draft. A switch (or any change of the active
provider's issuer or base URL) needs:

1. a test sign-in by the owner with exactly that configuration (its digest), under 15 minutes old,
   from the same session; it signs nobody in;
2. a dry run listing, per person, whether they are linked, would link by email, need an admin or
   have no account there ("cannot tell" when the provider cannot list its people);
3. a confirmed activation: one transaction sets the configuration, raises the auth epoch and ends
   every session; every instance follows at once and open sockets close.

The digest is a plain SHA-256 over the settings, secrets included, so only the owner sees it; the
audit entries of saving and switching name the provider and issuer, never the digest.

Instances sharing a database tell each other when access is taken away (sessions ended, a member
changed, roles changed) over Postgres `LISTEN`/`NOTIFY`, ids only, and close the affected live
updates and editing connections at once. A listener that loses its connection reconnects and then
checks every open socket again, since notices sent meanwhile are lost; every socket is also
checked once a minute. These checks compare the person's role and permissions with those the
connection started under, not only the session: a live update connection whose person's rights
changed closes, and the app reconnects under the new rights. Live updates are filtered per event
by what the person may read at that moment; who is looking at a project, doc or channel
(presence) was checked when they joined it, so it relies on these checks.

Switching to the built-in provider leaves every earlier password, passkey and second factor
unusable: each person resets their password. The owner's test for it is choosing their new
password. While another provider is active, the built-in pages answer 404.

### Redirect sign-in

For providers that send the browser away and back: the flow starts with a same-origin POST that
answers the URL; `state` is random, stored hashed, used once, valid 10 minutes, and bound to a
pre-login cookie of this browser, the provider, the epoch and the purpose (sign in, confirm, test).
PKCE (S256) and a nonce go along. The callback is a query-mode GET that answers `no-store` and
`Referrer-Policy: no-referrer`; it only returns to a path inside the app. Each provider and issuer
comes back to a path of its own (`/api/auth/redirect/callback/<hash of both>`), checked against
the flow, so a code of the active issuer that arrives with the state of a draft under test is
refused before any token endpoint sees it, whether or not the issuer sends `iss`.

### Requests to configured URLs

Requests to the URLs an owner configures for a provider connect to an address checked once and
pinned, follow no redirect, and are limited in time (10 s) and size (1 MiB). Private and loopback
addresses need `AUTH_ALLOW_PRIVATE_URLS=true`; link-local addresses (cloud metadata) are always
refused. The endpoints an OpenID Connect issuer's discovery names (token, keys, userinfo) may be
private only when the issuer itself answered from a private address, so an issuer on the open
network cannot point the server at the private network that setting opened. Failures only say
the provider could not be reached.

### Provider components

A sign-in provider is a boot component: it loads before the server listens, only from
`COMPONENTS_DIR`, and an upload can never be one or replace one. The host seals what a provider
keeps for a session (its token, an ID token) under `AUDIT_SECRET_KEY`, and core keeps a pending
second step the same way;
nothing of the provider's reaches the browser readable, and its `Set-Cookie` headers are never
relayed. Each call is limited to 20 seconds; one that fails or times out is a 503.

- **Better Auth server** (`auth-better-auth`): mail and password go to their `/sign-in/email`
  and the second step to their two-factor routes. Only the configured session cookie of theirs is
  ever read or forwarded. Every session is checked with `get-session?disableCookieCache=true`
  every 5 minutes, so a ban or a deletion there ends it here. Only their explicit answers end it
  (`null`, `FAILED_TO_GET_SESSION`, a banned or other person) or refuse a sign-in (a `400`, `401`
  or `403` with one of their refusal codes); any other answer is unavailable. Requests made for a
  browser carry its
  user agent, `Sec-CH-UA-Platform` and address, which their better-auth-scjwt binding checks.
  Their site's session is a cookie on the parent domain, which any host of that domain can set,
  for a longer path too. When it comes more than once it is refused, and when it comes once the
  person sees whom it signs in as and confirms ("Continue as …") before a session begins; the
  identity waits sealed in a cookie of core's for 5 minutes. What remains: someone who controls
  a sibling host can still offer a browser without a session of its own their account, which the
  person has to notice on that page.
- **Password service** (`auth-password-api`): every request is signed with a shared secret
  (HMAC-SHA256 over the time, a request id, the route and the body); the service refuses old,
  wrongly signed or repeated requests. Every answer, refusals and `ended` included, is signed back
  over the request id and the body, so nothing else on the way can say yes, refuse a password or
  end a session. Anything outside the contract (no answer, a slow, oversized, broken or unsigned
  one, only a `429` excepted) is unavailable, never a refusal. The subject is the
  service's stable id, never the address; confirming it is you sends that id.
- **OpenID Connect** (`auth-oidc`): authorization code flow with PKCE (S256) and the nonce and
  state core makes. The issuer must match exactly in discovery, in the `iss` sent back with the
  code (RFC 9207) and in the ID token; multi-tenant issuers are refused. ID tokens must be signed
  with an asymmetric algorithm the owner listed (`none` and HMAC never pass), with a key from the
  issuer's JWKS, kept for 10 minutes at most (a withdrawn key stops counting within that time)
  and fetched again, by one shared request, when a token's key is missing from it or does not
  check out; a fetch that fails is unavailable, never a refusal. Audience, `azp`, nonce and times
  are checked; the address counts as verified only when `email_verified` is true, and for Google
  only for Gmail or a Workspace account (`hd`), since Google also verifies company addresses on
  personal accounts; an optional allow-list by mail domain (for Google, `hd`) or group decides
  who may sign in. Entra ID sends no `email_verified`, so its addresses never count as verified.
  A second factor is read from `amr`
  or `acr`. Confirming it is you asks with `prompt=login` and `max_age=0` and needs an `auth_time`
  no older than the request, to the second and without the minute of clock tolerance tokens get,
  so the issuer's clock must not lag the server's. OpenID Connect cannot say whether a session
  still holds: a session made through it runs until it ends here.
- A provider may name a page the browser goes to after signing out here, to end its own session
  too (OpenID Connect's end-session page): `POST /api/auth/sign-out` answers it as `location`.

### Passwords and links

- Built-in passwords are 10 to 256 characters, hashed with argon2.
- Optional breached-password check against the Have I Been Pwned range API using k-anonymity; the
  first five hex characters of the password's SHA-1 hash are sent, not the password. If the check
  cannot complete, the change is refused (fails closed). Off by default.
- Password reset links, invite tokens and recovery links are single-use secrets stored hashed.
  Reset links expire after 24 hours; invites default to 7 days.
- Deactivating a member, resetting their second factor and resetting a password end that member's
  sessions.

## Signup

Signup is **closed** by default. The admin can open it to specific email domains. A new account from
signup is a `member`. Invited accounts take the role on the invite (`member` or `guest`).

## Secrets at rest

- `AUDIT_SECRET_KEY` derives keys with HKDF. Component secrets (the assistant's provider API keys
  among them, each sealed for its component) and generated VAPID private keys are sealed with
  AES-256-GCM. Only the last four characters of an AI key are shown.
- Calendar subscription tokens are stored as SHA-256 hashes.
- `audit rotate-secret` reseals component secrets, VAPID keys, the trail HMAC key, and the TOTP secrets and
  backup codes of two-factor enrolments under a new secret, in one transaction. It reads the previous
  secret from `AUDIT_PREVIOUS_SECRET_KEY` or the first line on stdin, never from its arguments.
  It raises the auth epoch, so every session ends, and every trusted device is asked for the
  second step again.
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
  and purges components, and confirms installing, updating and enabling with a fresh proof (see
  [Confirming it is you](#confirming-it-is-you)).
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
- After an upgrade the server rebuilds search text, references and the assistant's passages once in the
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

The assistant is a component: it reaches providers only through the host's network policy, public
`https` addresses or a host and port the operator lists for it in `COMPONENT_PRIVATE_HOSTS`. A
provider's answer to a failed call is never shown or stored, only its kind and HTTP status. No
provider is asked anything during an upgrade or while the assistant is off.

**Known gap:** outbound requests to `SMTP_URL` are not restricted by host or address. Only trusted
administrators should set it.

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
- No request goes to OpenUI or any other third party: only `@openuidev/lang-core` is used, its
  install script is not run (it is not a trusted dependency), and `OPENUI_TELEMETRY_DISABLED=1` and
  `DO_NOT_TRACK=1` are set in the image, CI and the dev shell and forced by the server at start.

## Reporting

Report vulnerabilities to the repository maintainers privately before public disclosure.
