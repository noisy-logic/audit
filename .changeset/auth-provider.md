---
"@audit/server": minor
---

Sign-in goes through a provider contract; core owns sessions. The built-in provider (passwords,
passkeys, TOTP and backup codes, resets) is the default and works as before.

- **Everyone signs in once more after the upgrade**: sessions move to core's own cookie
  (`__Host-audit_session` over HTTPS, `audit_session` over HTTP), still bound to the browser.
- Sign-in, second step, passkeys, resets and sign-out are under `/api/auth/*` in the API; the
  built-in provider's own pages moved to `/api/auth/builtin/*`.
- Installing or enabling a component, role management, changing a member's role, transferring
  ownership, the sign-in settings and linking a privileged account need a proof from `POST /api/auth/reauthenticate`, sent as the `Reauth-Proof`
  header (components no longer take a password in the body).
- New: identity links, linking by verified email (per provider, off by default), the owner's
  provider settings with test sign-in, dry run and switch, `audit auth recover`,
  `audit auth reauth-code`, `AUTH_PROVIDER=builtin` (recovery mode) and `AUTH_ALLOW_PRIVATE_URLS`.
- A link an admin makes by hand is a proposal until the person or the owner confirms it; people
  see, confirm and remove their own links under `/api/auth/identities`. A removed link stays
  removed: that identity links again only by hand, never by address or invite.
- The second-factor policy reads whether the sign-in itself used a second factor.
- The audit trail records redirect sign-ins and confirmations the provider refused, and sessions
  it ended there (`auth.session_ended`).
- A session now ends `sessionDays` (default 30 days) after the sign-in however active it is, and
  after `idleDays` (default 7 days) without use. Before, both counted from the last use.
- `audit rotate-secret` and `audit restore` end every session.
