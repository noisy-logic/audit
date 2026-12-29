# Admin console

Admins (`owner` and `admin` workspace roles) open the admin console from the workspace menu. It has
these pages, in the order shown in the navigation.

The instance loads fastest behind a reverse proxy that speaks HTTP/2 or HTTP/3 to browsers: the
server itself speaks HTTP/1.1, where a browser fetches the app's files six at a time. See
[Docker](../install/docker.md).

## Overview

Shows counts, the running version and `GIT_SHA` (when set), and a button to verify audit trail
integrity.

## Projects

Lists every project with its status. Actions:

- **Archive** and **unarchive**: archived projects are read-only.
- **Restore**: returns a soft-deleted project.
- **Delete**: permanent after the soft-delete retention window. You must type the project's name
  to confirm.

## Members

Lists workspace members. Admins manage members and guests; only the owner manages admins. Acting on
a member (changing their role, a reset link, resetting 2FA, revoking sessions, deactivating) also
needs every permission they hold: a member a custom role gave a component permission only the owner
holds is managed by the owner. For each member:

- Change the workspace role (`owner`, `admin`, `member`, `guest`). Ownership moves through **Transfer
  ownership**, which only the owner can use.
- **Password reset link**: creates a single-use link valid for 24 hours. When email is configured
  the link is emailed to the member and never shown to you. Without email only the owner can create
  one; share it privately. It works for an account whose password sign-in was removed too: setting
  the password gives the account its email and password sign-in back.
- **Deactivate** and **reactivate**: deactivation revokes all sessions and blocks sign-in.
- **Revoke sessions**: signs the member out everywhere.
- **Reset 2FA**: removes two-factor methods and revokes sessions.
- **Delete member**: removes the account. Owner only.
- **Open private channel**: lists the member's private channels and opens one read-only (see
  **Channels** below).
- **Access and sign-in**: what the member may do, each permission with where it comes from; the
  accounts at sign-in providers linked to theirs, where you link one by hand (it works once they or
  the owner confirm it), confirm or remove one; and the components acting on their behalf, which
  you can revoke. Removing a sign-in asks first and says what is lost (removing email and password
  also deletes their password, passkeys and second factor, and ends their sessions). The last sign-in
  of an account has no **Remove**, and the server refuses it too: to shut someone out, deactivate
  them instead.

## Invites

Create invitations with:

- Email (required): the new account gets this address.
- Role: `member` or `guest`.
- Expiry in hours (1–2160; default 7 days).
- Teams to join, project grants, and an internal note.

The invite link is shown once and works once. **Revoke** disables an invite; the event is recorded.
Open invites without an email, created by earlier versions, no longer work and are listed as revoked.

## Teams

Create teams, add members, set a member as `lead`, or remove members. A team that holds roles gives
them to everyone in it, so only someone with `roles.manage` who holds those roles adds people to it
(or invites into it); its lead alone cannot.

## Roles

**Admin → Roles** lists the roles and who holds them. Workspace rights are permissions; roles are sets of them. See
[Permissions and roles](../security.md#permissions-and-roles) for the full model. Requires
`roles.manage`, which owners and admins have.

- **Permissions** (`GET /api/permissions`): core's and components' (with whether the component is enabled), each with its title,
  whether it applies workspace-wide or on projects, whether a role may hold it, and which built-in
  roles hold it by default.
- **Roles** (`GET /api/roles`): the built-in roles (read-only), components' roles and custom roles.
  Create, edit and delete custom roles (`POST /api/roles`, `PATCH` and `DELETE /api/roles/<id>`).
  You can put in a role only permissions you hold; member management, private reads, access
  overrides, workspace settings, AI configuration, role management and components never go in a
  role.
- **Assignments** (`GET`, `POST /api/role-assignments`, `DELETE /api/role-assignments/<id>`): give
  a role to a person or a team, workspace-wide or on one project. You can give only what you hold.
  A role on a project gives only its project permissions there. Guests get roles only on projects.
- **Effective permissions** (`GET /api/members/<id>/permissions`): what a member may do, each
  permission with where it comes from (their built-in role, a role given to them, or one given to a
  team they are in), and the roles that reach them but give nothing, with why (component not
  enabled, guest, workspace permission on a project). Members see their own.
- **Component updates**: when an update adds permissions to a component's role that is assigned, the
  role keeps what it had and lists the rest as pending; the owner confirms it
  (`POST /api/roles/<id>/confirm`).

Every change is in the audit trail with what was before and after. The people it affects are
reconnected with their new rights.

## Audit

Lists audit trail events in words ("Password reset link created"), each with who did it and what it
concerned by name; hover a name for its id. Filter by who, action, project and a range of days
(**From**, **To**). **Verify integrity** recomputes the hash chain and reports whether it is intact;
**Export CSV** downloads the events. Requires `trail.read`, which owners and admins have.

## Workspace

Settings for the whole workspace:

| Setting                                             | Values and limits                                                                                                  |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Name, accent color, default language, default theme | Default language `en`; theme `system` by default                                                                   |
| Two-factor policy                                   | `off`, `admins` (owner, admins and anyone a role gives an admin permission), or `everyone`                         |
| Members can invite                                  | Off by default                                                                                                     |
| Session days                                        | 1–365 (default 30)                                                                                                 |
| Idle days                                           | 1–90 (default 7)                                                                                                   |
| Trail retention days                                | 30–3650 (default 365)                                                                                              |
| Editor: source mode                                 | Off by default; when on, each person can opt in to Markdown source mode (and Vim keys) under **Settings → Editor** |

## Access

Review who can reach which entity. Shows access by item and by person. Requires `access.override`,
which owners and admins have. Changes made here are recorded in the audit trail.

## Security

- **Signup policy**: `closed` (default) or `domains`, with a list of allowed email domains.
- **Breached-password check**: on or off. When on, the password check refuses passwords found in
  known breaches, and fails closed if the check service cannot be reached.
- **Minimum password length**: shown read-only (10).
- **Sign-in provider** (the owner only): choose a provider, fill in and save its settings, check the
  connection, run the report of who would match before switching, link your own account, and switch.
  Linking accounts by verified email is your choice per provider. If a provider locks you out,
  recovery works only from the server (`audit auth recover`). See [Sign-in](sign-in.md).

## Email

Shows whether email is configured (`SMTP_URL` and `MAIL_FROM`) and lets you send a test message.
When SMTP is not configured, email notifications are unavailable.

## Storage

Shows storage usage and lets you clean up orphaned files (files with no owning record). Under
**Export** it downloads a full NDJSON export of the workspace (`POST /api/admin/export`) and every
doc you can read as a vault `.zip` (`POST /api/vault/export`); a vault is imported from a project's
docs.

## Retention

| Data          | Range                             | Default               |
| ------------- | --------------------------------- | --------------------- |
| Audit trail   | 30–3650 days                      | 365                   |
| Deleted files | 1–3650 days                       | per workspace setting |
| Messages      | 1–3650 days, or empty for forever | forever               |

Message purging keeps pinned messages; replies to purged messages become tombstones.

## Branding

- Workspace name (1–80 characters).
- Logo: PNG, JPEG or WebP, up to 2 MiB.
- Accent color and default theme.

## Maintenance

- **Rebalance boards**: re-sequences task positions on every board.
- **Compact docs**: merges stored document updates to reduce size.
- **Reindex search**: rebuilds full-text search entries.
- **System health**: whether the server and its database answer (`/readyz`).

## AI

The AI assistant is a component: its settings, providers, usage and reembedding are on its own
admin page. See [AI assistant](assistant.md).

## Channels

**Members → Open private channel** lists the private channels a member belongs to (listing them is
recorded as `admin.private_channels_listed`). Opening one shows a read-only view that says "You are
reading this private channel as an administrator. Access is logged." Every open is recorded in the
audit trail as `admin.read_private`.

Direct messages and group direct messages are not listed and cannot be opened by owners or admins;
they stay private to their participants. See [ADR 0003](../decisions/0003-admin-access-to-dms.md).

## Personal daily notes

Daily notes are private to the person who keeps them; owners and admins do not see them in the doc
tree, search, the quick switcher, the access review, the workspace export, AI answers or the audit
trail (including after a deleted note is purged). Their owner's own data export includes them, and
deleting a member deletes their notes. **Members → Open personal notes** lists a member's notes
(listing them is recorded as `admin.private_docs_listed`). Opening one shows a read-only view that
says "You are reading this personal note as an administrator. Access is logged." Every open is
recorded in the audit trail as `admin.read_private`.
