---
"@audit/server": minor
---

Three sign-in providers ship as bundled components, set up by the owner with a connection test, a
test sign-in and a dry run (see the admin guide's "Sign-in" page):

- **Better Auth server** (`auth-better-auth`): people sign in with the mail and password of your
  company's Better Auth, or continue with the session of its site, with or without
  better-auth-scjwt. Someone banned or deleted there is out here within 5 minutes.
- **Password service** (`auth-password-api`): a small signed JSON API in front of your own
  accounts (`/check`, and optionally `/second-step`, `/session`, `/sign-out`), with a complete
  example service to copy.
- **OpenID Connect** (`auth-oidc`): Keycloak, Authentik, Okta, Entra ID, Google Workspace and
  others, with PKCE, an exact issuer, an allow-list by mail domain or group, second factors from
  `amr`/`acr` and signing out at the provider. Multi-tenant issuers are refused. With Google, an
  address counts only for Gmail or a Workspace account, and allowed domains are checked against
  its `hd`.

`POST /api/auth/sign-out` now answers `200 { location }`: where the browser goes to end the
provider's own session too, or `null`. Components get `signOutUrl` for it.

`host.auth.fetch` answers say whether they came from a `private` address, and `publicOnly: true`
refuses private addresses even under `AUTH_ALLOW_PRIVATE_URLS=true`. OpenID Connect uses it: an
issuer on the open network cannot name private token, key or userinfo endpoints.

A component's `second_factor` step may name the `subject` whose password it was. Core then
answers a right password like a wrong one for someone it would not sign in afterwards (no account
or invite here, deactivated), and records it.
