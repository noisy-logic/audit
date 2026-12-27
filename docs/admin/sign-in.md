# Sign-in

Exactly one **sign-in provider** proves who someone is. Whatever it is, the app keeps its own
sessions, limits, second-factor policy and audit trail: the provider only says "this is subject X
of issuer Y, with this address". Only the **owner** sees and changes the sign-in settings (**Admin → Security**, under Sign-in provider), and
every change asks them to confirm it is them.

## Choosing a provider

| Provider                                    | Choose it when                                                                        | People sign in with                                                         | Their account ended                                            |
| ------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | -------------------------------------------------------------- |
| **Built-in** (default)                      | The workspace keeps its own accounts                                                  | Password, authenticator app, backup codes, passkeys                         | An admin deactivates them here                                 |
| **Better Auth server** (`auth-better-auth`) | Your company already runs Better Auth (with or without better-auth-scjwt)             | Their mail and password in this app's form, or the session of your own site | Out within 5 minutes                                           |
| **Password service** (`auth-password-api`)  | Your accounts live in your own system and you can put a small HTTP API before it      | Their mail and password in this app's form                                  | Out within 5 minutes with the session check on                 |
| **OpenID Connect** (`auth-oidc`)            | You have an identity provider: Keycloak, Authentik, Okta, Entra ID, Google Workspace… | A button that sends them to it                                              | Out when their session here ends; deactivate them here at once |

All three components ship with the server (in `COMPONENTS_DIR`). Install the one you want under
**Admin → Components**; uploads can never be a sign-in provider. A provider whose address is on
your own network (a private or loopback address) also needs `AUTH_ALLOW_PRIVATE_URLS=true` on this
server; link-local addresses never work. The setting opens private addresses only to what you
configure: an OpenID Connect issuer on the open network may not name private ones for its token,
key or userinfo endpoints, so put the issuer itself on your network when they are.

## The steps for every provider

1. **Install** the component.
2. **Fill in its settings** in the sign-in settings (`PUT /api/auth/providers/<id>/settings`).
   This saves a draft; nobody signs in with it yet. Secret fields are stored encrypted and never
   shown again; leaving one empty keeps it, unless the address (issuer, base URL) changed: a
   secret is only ever sent to the address it was entered for.
3. **Run the connection test** (`POST /api/auth/providers/<id>/check`). Each step says what failed
   and what to change.
4. **Sign in yourself** with the draft (`POST /api/auth/providers/<id>/test`, or the redirect for
   OpenID Connect). It signs nobody in; it proves the draft works for you. If your account there
   has another address, link it from the test (`POST /api/auth/providers/<id>/link-owner`).
5. **Look at the dry run** (`POST /api/auth/providers/<id>/dry-run`): who is linked already, who
   links by verified address, who needs an admin, and who has no account there ("cannot tell"
   when the provider cannot list its people).
6. **Activate** within 15 minutes of the test (`POST /api/auth/providers/<id>/activate`). Every
   session ends, on every instance; people sign in again with the new provider.

Changing a setting of the active provider later is the same: save, test, activate. Changing its
address (the issuer, the base URL) makes everyone new to it, like a switch to another provider.

## Better Auth server

For a company that runs [Better Auth](https://www.better-auth.com) for its own site.

1. Install **Sign-in with your Better Auth server**.
2. Settings:
   - **Address**: their `baseURL`, such as `https://auth.example.com`; **base path** if it is not
     `/api/auth`.
   - **Session cookie**: `__Secure-better-auth.session_token` over HTTPS,
     `better-auth.session_token` over plain HTTP, or their `cookiePrefix` in place of
     `better-auth`. It is the only cookie of theirs ever read or sent.
   - **Mail and password here** (on by default): people type them into this app's form and the
     app passes them to their `/sign-in/email`. Their two-factor (`/two-factor/verify-totp`,
     backup codes) is asked here as the second step.
   - **Their site's session** (`sharedSession`): offers "Continue with your \<site\> session" when
     both run under one parent domain and their cookie is set for it (`crossSubDomainCookies`).
     Name the button (`siteName`). For confirming it is you, give their **sign-in page**. People
     see whom their session signs in as and confirm it: any host of the parent domain can set that
     cookie, so only give other teams' hosts under it to people you trust.
   - **Header tokens** when their tokens travel in a header rather than a cookie.
   - **Second-factor field**: for their site's session, the field of their session that records a
     second factor, if they keep one: `true`, or the time it was used, between the session's start
     and now. Anything else (`0`, `false`, another time) counts as no second factor.
3. On their server, add this app's address to `trustedOrigins`. Better Auth checks the origin of
   requests that carry cookies: here the second step and the sign-out.
4. Run the connection test: it checks the address, the base path and the trusted origin.

Sessions are checked at their server every 5 minutes (`get-session`, never from a cache), so
someone they ban or delete is out here within that time. Signing out here signs out there.

Only Better Auth's own answers sign anyone out or count as a wrong password, never a proxy, a
firewall or a maintenance page answering in its place:

- A session ends when `get-session` answers `200` with `null` (no session), `401` with
  `FAILED_TO_GET_SESSION`, or a person who is banned or not the one it signed in. Any other
  answer, a `401`, `403`, `404` or a page that is not a session, means their server is unavailable.
- A sign-in or a code is refused when a `400`, `401` or `403` carries one of their codes:
  `INVALID_EMAIL_OR_PASSWORD`, `INVALID_EMAIL`, `EMAIL_NOT_VERIFIED`, `BANNED_USER` (admin
  plugin), `INVALID_CODE`, `INVALID_BACKUP_CODE`, `INVALID_TWO_FACTOR_COOKIE`, `OTP_HAS_EXPIRED`,
  `TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE`, `TOTP_NOT_ENABLED` or `BACKUP_CODES_NOT_ENABLED` (Better
  Auth 1.7). Only these count against the account. A `403` whose code names the origin means this
  app is missing from `trustedOrigins`.

Limits: the app counts wrong passwords and wrong codes as described under the password service
below. Better Auth has its own limits on sign-in and on each two-factor attempt; keep them on.

### With better-auth-scjwt

scjwt binds each of their tokens to the browser's network, user agent and `Sec-CH-UA-Platform`.
The app forwards these for every request it makes for a browser. Better Auth reads the client
address only from headers (`x-forwarded-for` by default) and takes a single entry when they set no
`trustedProxies`.

| Their mode                    | Mail and password here | Their site's session                                                                                                      |
| ----------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `loose`                       | Works                  | Works                                                                                                                     |
| `dynamic`                     | Works                  | Works                                                                                                                     |
| `strict`                      | Works                  | Only if their server takes the browser's address from this app: add this app's outgoing address to their `trustedProxies` |
| Tokens in a header (any mode) | Works                  | Not possible: no cookie is shared                                                                                         |

Mail and password work in every mode because the app sends the same browser signals each time it
asks their server.

## Password service

For accounts in your own system. You write a small service in front of it with four routes; the
server includes a complete one to copy, `components/auth-password-api/example/service.ts` (about
200 lines, no dependencies, run with `bun service.ts`).

1. Pick a shared secret of at least 32 random characters (`openssl rand -hex 32`). Give it to the
   service and to the app.
2. Run the service where this server can reach it, over HTTPS unless it is on your own network.
3. Install **Sign-in with your company's password service** and fill in:
   - **Address**: where the routes are, such as `https://login.example.com/audit`.
   - **Shared secret**.
   - **Second step**, **Session check**, **Sign-out there**: on for the optional routes your
     service has.
   - **Password reset page**: where "Forgot password" leads, your own page.
   - **Field names**: for a service that already exists, one `name=theirs` per line, such as
     `id=user_id` or `id=user.uuid` (a dot reaches into an object;
     `__proto__`, `prototype` and `constructor` are refused).
4. Run the connection test. It checks that the service refuses a made-up address, that it refuses
   a request signed with another secret, and that `/session` says `ended` for someone it does not
   know.

### The contract

Every request is a `POST` with a JSON body and these headers:

| Header             | Value                                                                                                  |
| ------------------ | ------------------------------------------------------------------------------------------------------ |
| `Audit-Timestamp`  | Seconds since 1970                                                                                     |
| `Audit-Request-Id` | 32 hexadecimal characters, new for every request                                                       |
| `Audit-Signature`  | `v1=` and the hex HMAC-SHA256, under the shared secret, of `<timestamp>\n<request id>\n<path>\n<body>` |

`<path>` is the route (`/check`), whatever prefix the address has; `<body>` is the bytes as sent.
The service must refuse, with `401 {"error":"signature"}`, a request whose signature is wrong,
whose time is more than 5 minutes off, or whose request id it has seen in the last 10 minutes.
Compare signatures in constant time.

Every answer carries `Audit-Signature: v1=<hex HMAC-SHA256 of "<request id>\n<body>">`, so the
app knows it came from your service, refusals too: a signed `401` or `403` (any body, empty
included) means wrong credentials, a signed `423` a locked account. Only `429` (with
`Retry-After`) may come unsigned, since it counts against nobody. An unsigned `401`, `403`, `404`
or `423` is what a proxy or a firewall in front of the service answers: the app takes it as
unavailable, never as a wrong password or an ended session.

| Route                     | Body                          | Answers (`status`)                                                                                                                                                     |
| ------------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/check`                  | `{ email, password, id? }`    | `ok` with `id`, `email`, `emailVerified`, `name`, `mfa`, `session`; `second_step` with `id`, `challenge` and `methods`; `invalid`; `ended`; `locked` with `retryAfter` |
| `/second-step` (optional) | `{ challenge, method, code }` | The same as `/check`; `method` is `totp` or `backup_code`                                                                                                              |
| `/session` (optional)     | `{ id, session }`             | `active` or `ended`, signed, asked every 5 minutes per session                                                                                                         |
| `/sign-out` (optional)    | `{ id, session }`             | Anything; told when a session here ends                                                                                                                                |

- `id` is your **stable id** for the person: it never changes and is never reused. Never the
  address: someone whose address changes stays the same person here. Send it as text; a number
  is taken only up to 2^53 - 1 (9007199254740991), and a larger one is refused, since two such ids
  would read as the same person. Your test sign-in during the switch shows it.
- With `id` in `/check`, someone is confirming it is them: check that person's password, whatever
  their address is now. A `second_step` answer names the person whose password it was in `id`;
  it confirms nobody else. For someone this app would not sign in (no account or invite here,
  deactivated), the app answers a right password with a second step like a wrong one.
- `status` is text. Left out, an answer with an `id` means `ok`; any other value that is not text
  (`false`, `0`, `null`) makes the answer one outside the contract, so do not map `status` to a
  yes/no field of your own.
- `emailVerified: true` only when you know they own the address. Without it, nobody is linked by
  address.
- `mfa: true` when your own sign-in used a second factor; the second step here counts on its own.
- Answer a wrong password and an unknown address the same way, and take as long for both.
- End a challenge after 5 wrong codes, and accept each code once: a TOTP code is spent once a
  sign-in used it, even within its 30 seconds.

**Who limits what.** The app limits every sign-in it passes on: per client address (sign-ins, and
5 second steps a minute) and per account (wrong passwords from one address, from all addresses,
and wrong codes, of which the fifth locks the account whatever address they come from). Your
service limits its own routes: the challenge and code rules above, and its own lockout for wrong
passwords if it has one (answer `locked`, `423` or `429`; the app then counts nothing). Keep
yours on even though the app has its own: the app's counts live in one server's memory and start
over at a restart, and the service may be called by more than this app.

Anything else (no answer within 10 seconds, an answer over 1 MiB, a broken or unsigned answer, a
status outside the contract) means the service is unavailable: people see that sign-in is
unavailable, never "wrong password", it counts against nobody, and nobody is signed out for it.

## OpenID Connect

1. At your identity provider, register an application (a "client"):
   - type: web application, authorization code flow, PKCE with S256;
   - redirect address: the one the sign-in settings show once the issuer is saved (`redirectUri`
     in `GET /api/auth/providers`), `<AUDIT_URL>/api/auth/redirect/callback/<22 characters>`.
     Each issuer has its own, so a code one issuer sends back is never taken for another's
     sign-in; it changes when the issuer changes;
   - with "sign out there too": post-logout redirect address `<AUDIT_URL>/sign-in`;
   - ID tokens signed with an asymmetric algorithm (RS256 or ES256 are the usual ones).
2. Install **Sign-in with OpenID Connect** and fill in:
   - **Issuer**: exactly as the provider names it in its discovery document, such as
     `https://id.example.com/realms/acme` (Keycloak), `https://login.microsoftonline.com/<tenant
     id>/v2.0` (Entra ID) or `https://accounts.google.com`. A trailing slash counts.
   - **Client id** and, for a confidential client, **client secret**.
   - **Button**: what the sign-in button says.
   - **Allowed mail domains** and **allowed groups**: when either is set, only people with a
     verified address in a listed domain, or in a listed group (as the **groups claim** names
     them, `groups` by default), may sign in.
   - **Second factor values**: `amr` or `acr` values that mean a second factor was used (`mfa`
     when empty).
   - **Signing algorithms**: those the ID token may use (RS256 and ES256 when empty). HMAC and
     `none` are never accepted.
   - **Extra scopes**: such as `email` and `profile`, if your provider needs them to include the
     address.
   - **Sign out there too**: signing out here then also ends the session at the provider.
3. Run the connection test: discovery and the exact issuer, PKCE, the signing keys, the client id
   and secret (a made-up code must fail as `invalid_grant`, not `invalid_client`) and, if asked
   for, the end-session page.

### Google

`https://accounts.google.com` signs in **any** Google account, not only your organization's.
Google sets `email_verified` for an address it checked once, and a personal Google account can be
made with a company address, which stays "verified" after the person leaves the company. Google
itself says it is authoritative only for Gmail addresses and for Google Workspace accounts, whose
ID token carries `hd`, the organization's domain
([Verify the Google ID token](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token));
of `hd` it says "You must check this claim when restricting access to a resource to only members
of certain domains", and that its absence means the account does not belong to a Google hosted
domain
([OpenID Connect: ID token claims](https://developers.google.com/identity/openid-connect/openid-connect#an-id-tokens-payload)).
So for this issuer:

- an address counts as verified only with `email_verified` and either `hd` or a `@gmail.com`
  address; a personal account with your company's address links nobody and matches no invite;
- **allowed mail domains** are checked against `hd`, not the address: list your Workspace
  domain (`acme.com`), and `gmail.com` only if Gmail accounts may sign in.

Without an allow-list, any Google account can still sign in when an admin has linked it or an
invite matches its address; set **allowed mail domains** to your Workspace domain.

### Microsoft Entra ID

Entra ID needs the same care for another reason: it sends no `email_verified`, and Microsoft
documents its `email` claim as not guaranteed to be correct and mutable over time, never to be
used for authorization
([Optional claims reference](https://learn.microsoft.com/en-us/entra/identity-platform/optional-claims-reference)).
The app therefore never counts an Entra address as verified: nobody is linked by address,
invites do not match, and **allowed mail domains** admit nobody. Use **allowed groups** (the
`groups` claim, as object ids unless you configure names) to limit who signs in, and link people
by hand. Do not add a claims mapping that sends `email_verified: true` for every address: a
guest or a user whose address an admin typed would then count as verified.

A **multi-tenant issuer** (Entra ID's `common`, `organizations` or `consumers`, or any issuer with
`{tenantid}`) is refused: it signs in people of any organization, and each token names their own
tenant, so the issuer cannot be checked exactly. Use your tenant's own issuer.

What the app checks on every sign-in: the state it made (single use, this browser, 10 minutes),
PKCE, the nonce, the issuer (also the `iss` the provider sends back with the code), the audience,
the signature with a listed algorithm and a key the issuer publishes (its keys are asked for again
every 10 minutes, so a withdrawn key stops counting within that time, and at once when a token's
key is not among them or does not check out, so a rotation needs no restart, with or without key
ids; keys that cannot be had make sign-in unavailable), the token's times, and `email_verified`.
Confirming it is you sends people to sign in
there again (`prompt=login`, `max_age=0`) and needs an `auth_time` no older than the request, to
the second, for the same subject. There is no clock tolerance here: keep the issuer's clock and
this server's in sync (NTP), or a confirmation may be refused. For Google, the address also needs
`hd` or Gmail, as above.

OpenID Connect has no way to ask whether a session still holds. Someone removed at the provider
keeps their session here until it ends (`idleDays`, `sessionDays`); deactivate them here to end it
at once.

## Switching with people who already have accounts

When someone signs in through the new provider, the app looks for their account in this order:

1. **Their link** to this provider and issuer. Once linked, a changed address at the provider
   changes nothing.
2. **An account with the same address**, if you turned on "link by verified email" for this
   provider, the provider vouches for the address, the address is plain ASCII and the person holds
   no more than a member's default rights. Their old password, passkeys, second factor and sessions
   end; they and you are told.
3. **An open invite** to that address: the account is made and linked.
4. Otherwise they are refused and **an admin links them by hand**
   (`POST /api/members/<id>/identities`). Links an admin makes need the person's or the owner's confirmation.

Admins and anyone holding more than the member defaults are never linked by address: link them by
hand before you activate, or have them use an invite. The dry run shows who falls where.

A link that the person or an admin removed stays removed: that identity is never linked again by
address or invite, only by an admin by hand.

## What happens to passwords

- Switching away from the built-in provider leaves every password, passkey, authenticator app and
  backup code here unusable. Passwords now live with the provider; "Forgot password" leads to the
  reset page you set (Better Auth server, password service) or to your identity provider.
- Switching back to the built-in provider does not bring them back: everyone sets a new password
  through a reset link, your own being the one you chose for the test. `audit reset-password`
  prints a link for one person.

## When their server is down

- Signing in answers **unavailable** (503), never "wrong password", and counts against nobody.
  Nobody is signed out for it. The same holds while a proxy, a firewall or a maintenance page
  answers in its place: only the provider's own answer ends a session or refuses a password.
- People already signed in keep working until their session must be checked again (5 minutes after
  the last check for the Better Auth server and a password service with the session check on);
  then their requests answer unavailable until the server is back. OpenID Connect sessions are not
  checked and keep working.
- The connection test says what fails.

## Recovery

When nobody can sign in (the provider is gone, its settings are wrong, its component fails to
start), recover from the server; nothing in the browser can do it.

1. `audit auth recover` prints a one-time link (15 minutes) for the owner. It opens a session
   limited to the sign-in settings, for at most an hour.
2. If the configured provider cannot even start, set `AUTH_PROVIDER=builtin` and restart: the
   server runs in recovery mode, where only that link signs in and other sessions wait. A sign-in
   component that fails to start puts the server in recovery mode by itself.
3. Fix the settings, or switch to another provider (the built-in one included), with the usual
   test and activation. Then unset `AUTH_PROVIDER` and restart.

`COMPONENTS=false` (safe mode) loads no component, so a provider component cannot sign anyone in:
sign-in answers unavailable while existing sessions keep working. The active provider's component
cannot be disabled, uninstalled or purged; switch to another provider first. Its updates take
effect at the next start.
