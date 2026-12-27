/**
 * An OpenID Connect issuer in the test process: discovery, authorization with PKCE, the token
 * endpoint, JWKS, userinfo and an end-session page. It can be told to misbehave in the ways a
 * broken or hostile issuer would: another issuer or audience, another nonce, `alg: none`, HMAC with
 * its public key, no signature, a key it does not publish, an expired token, a replayed code, an
 * unverified address, another subject, an old `auth_time`.
 */
import { exportJWK, exportSPKI, generateKeyPair, type JWK, type JWTPayload, SignJWT } from "jose"
import { createHash, randomBytes } from "node:crypto"

export interface TheirAccount {
  sub: string
  email: string
  emailVerified: boolean
  name: string
  groups: Array<string>
  /** `amr` of their sign-ins, such as ["pwd", "mfa"]. */
  amr: Array<string>
}

export interface Misbehaviour {
  /** The discovery document names this issuer. */
  discoveryIssuer?: string
  /** Tokens carry these instead of the right values. */
  issuer?: string
  audience?: string
  nonce?: string
  subject?: string
  emailVerified?: boolean
  /** How the token is (not) signed. */
  signing?: "none" | "unsigned" | "hmac-public-key" | "unpublished-key"
  expired?: boolean
  /** `auth_time` this many seconds ago, even after asking the person again. */
  authTimeAgo?: number
  /** Codes work more than once and without the PKCE verifier. */
  acceptReplayedCodes?: boolean
  /** The way back carries no `iss` (RFC 9207 is optional; many issuers send none). */
  omitIss?: boolean
  /** Neither its keys nor its tokens carry a key id. */
  omitKid?: boolean
  /** Tokens are signed with the key it withdrew at the last rotation. */
  signWithWithdrawn?: boolean
  /** Its JWKS answers 503. */
  jwksDown?: boolean
}

interface Key {
  readonly kid: string
  readonly privateKey: CryptoKey
  readonly jwk: JWK
  readonly spki: string
}

const newKey = async (): Promise<Key> => {
  const { publicKey, privateKey } = await generateKeyPair("RS256", { extractable: true })
  const kid = randomBytes(6).toString("hex")
  return {
    kid,
    privateKey,
    jwk: { ...(await exportJWK(publicKey)), kid, alg: "RS256", use: "sig" },
    spki: await exportSPKI(publicKey),
  }
}

const base64url = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url")

const now = () => Math.floor(Date.now() / 1000)

const signWith = (claims: JWTPayload, signer: Key, withKid = true) =>
  new SignJWT(claims)
    .setProtectedHeader(withKid ? { alg: "RS256", kid: signer.kid } : { alg: "RS256" })
    .sign(signer.privateKey)

export const startTheirIssuer = async (clientId: string, clientSecret: string) => {
  let key = await newKey()
  /** The key the last rotation withdrew. */
  let withdrawn = key
  const accounts = new Map<string, TheirAccount>()
  const codes = new Map<
    string,
    {
      readonly email: string
      readonly nonce: string
      readonly challenge: string
      readonly redirectUri: string
      readonly authTime: number
      used: boolean
    }
  >()
  const accessTokens = new Map<string, string>()
  const endSessions: Array<URLSearchParams> = []
  const authorizations: Array<URLSearchParams> = []
  /** Token requests as they arrived. */
  const tokenRequests: Array<URLSearchParams> = []
  let misbehave: Misbehaviour = {}
  /** Who is signed in at the issuer, and since when (seconds). */
  let current: { email: string; authTime: number } | null = null
  let issuer = ""

  const sign = async (claims: JWTPayload) => {
    switch (misbehave.signing) {
      case "none":
        return `${base64url({ alg: "none", typ: "JWT" })}.${base64url(claims)}.`
      case "unsigned": {
        const [header = "", payload = ""] = (await signWith(claims, key)).split(".")
        return `${header}.${payload}.`
      }
      case "hmac-public-key":
        return new SignJWT(claims)
          .setProtectedHeader({ alg: "HS256", kid: key.kid })
          .sign(new TextEncoder().encode(key.spki))
      case "unpublished-key": {
        const other = await newKey()
        return signWith(claims, { ...other, kid: key.kid })
      }
      default:
        return signWith(
          claims,
          misbehave.signWithWithdrawn === true ? withdrawn : key,
          misbehave.omitKid !== true,
        )
    }
  }

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (request) => {
      const url = new URL(request.url)
      const path = url.pathname.slice("/realms/acme".length)
      switch (path) {
        case "/.well-known/openid-configuration":
          return Response.json({
            issuer: misbehave.discoveryIssuer ?? issuer,
            authorization_endpoint: `${issuer}/authorize`,
            token_endpoint: `${issuer}/token`,
            jwks_uri: `${issuer}/jwks`,
            userinfo_endpoint: `${issuer}/userinfo`,
            end_session_endpoint: `${issuer}/logout`,
            response_types_supported: ["code"],
            code_challenge_methods_supported: ["S256"],
            id_token_signing_alg_values_supported: ["RS256"],
            token_endpoint_auth_methods_supported: ["client_secret_basic"],
          })
        case "/jwks": {
          if (misbehave.jwksDown === true) return new Response(null, { status: 503 })
          const { kid: _, ...withoutKid } = key.jwk
          return Response.json({ keys: [misbehave.omitKid === true ? withoutKid : key.jwk] })
        }
        case "/authorize": {
          const query = url.searchParams
          authorizations.push(query)
          if (current === null || query.get("client_id") !== clientId) {
            return new Response("Sign in at Acme", { status: 200 })
          }
          // `prompt=login`: the person enters their password again.
          if (query.get("prompt") === "login") current.authTime = now()
          const code = randomBytes(16).toString("hex")
          codes.set(code, {
            email: current.email,
            nonce: query.get("nonce") ?? "",
            challenge: query.get("code_challenge") ?? "",
            redirectUri: query.get("redirect_uri") ?? "",
            authTime:
              misbehave.authTimeAgo === undefined
                ? current.authTime
                : now() - misbehave.authTimeAgo,
            used: false,
          })
          const back = new URL(query.get("redirect_uri") ?? "")
          back.searchParams.set("code", code)
          back.searchParams.set("state", query.get("state") ?? "")
          if (misbehave.omitIss !== true) back.searchParams.set("iss", issuer)
          return new Response(null, { status: 302, headers: { location: back.toString() } })
        }
        case "/token": {
          const expected = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`
          if (request.headers.get("authorization") !== expected) {
            return Response.json({ error: "invalid_client" }, { status: 401 })
          }
          const form = new URLSearchParams(await request.text())
          tokenRequests.push(form)
          const issued = codes.get(form.get("code") ?? "")
          const verifier = form.get("code_verifier") ?? ""
          const replays = misbehave.acceptReplayedCodes === true
          if (
            issued === undefined ||
            (issued.used && !replays) ||
            issued.redirectUri !== form.get("redirect_uri") ||
            (!replays &&
              createHash("sha256").update(verifier).digest("base64url") !== issued.challenge)
          ) {
            return Response.json({ error: "invalid_grant" }, { status: 400 })
          }
          issued.used = true
          const account = accounts.get(issued.email)!
          const at = misbehave.expired === true ? now() - 900 : now()
          const claims: JWTPayload = {
            iss: misbehave.issuer ?? issuer,
            sub: misbehave.subject ?? account.sub,
            aud: misbehave.audience ?? clientId,
            iat: at,
            exp: at + 300,
            nonce: misbehave.nonce ?? issued.nonce,
            auth_time: issued.authTime,
            email: account.email,
            email_verified: misbehave.emailVerified ?? account.emailVerified,
            name: account.name,
            groups: account.groups,
            amr: account.amr,
          }
          const accessToken = randomBytes(16).toString("hex")
          accessTokens.set(accessToken, issued.email)
          return Response.json({
            access_token: accessToken,
            token_type: "Bearer",
            expires_in: 300,
            id_token: await sign(claims),
          })
        }
        case "/userinfo": {
          const email = accessTokens.get(
            (request.headers.get("authorization") ?? "").replace(/^Bearer /, ""),
          )
          const account = email === undefined ? undefined : accounts.get(email)
          if (account === undefined) return new Response(null, { status: 401 })
          return Response.json({
            sub: account.sub,
            email: account.email,
            email_verified: account.emailVerified,
          })
        }
        case "/logout":
          endSessions.push(url.searchParams)
          current = null
          return new Response("Signed out at Acme")
        default:
          return new Response(null, { status: 404 })
      }
    },
  })
  issuer = `http://127.0.0.1:${server.port}/realms/acme`

  return {
    issuer,
    /** Authorization requests as they arrived. */
    authorizations,
    tokenRequests,
    /** End-session requests as they arrived. */
    endSessions,
    add: (account: Partial<TheirAccount> & { email: string }) => {
      const full: TheirAccount = {
        sub: randomBytes(8).toString("hex"),
        emailVerified: true,
        name: account.email,
        groups: [],
        amr: ["pwd"],
        ...account,
      }
      accounts.set(full.email, full)
      return full
    },
    account: (email: string) => accounts.get(email)!,
    /** The person signs in at the issuer, as its login page would have it. */
    signIn: (email: string) => {
      current = { email, authTime: now() }
    },
    misbehave: (how: Misbehaviour) => {
      misbehave = how
    },
    /** A new signing key; the old one is no longer published. */
    rotate: async () => {
      withdrawn = key
      key = await newKey()
    },
    stop: () => server.stop(true),
  }
}

export type TheirIssuer = Awaited<ReturnType<typeof startTheirIssuer>>
