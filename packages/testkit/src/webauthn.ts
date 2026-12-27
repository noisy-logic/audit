/**
 * A software passkey for tests: an ES256 key made with WebCrypto that answers a server's
 * registration and sign-in options the way a browser and its authenticator would, with "none"
 * attestation. Each answer can be bent the ways a hostile or broken client would: another
 * origin, no user verification, a signature counter that goes back.
 *
 * Dependency-free on purpose (its own small CBOR writer), so the upgrade fixture's scripts can use
 * it against older releases too.
 */
import type { webcrypto } from "node:crypto"

/** What a passkey needs to sign again later: kept in fixtures, restored with `SoftPasskey.restore`. */
export interface SavedPasskey {
  /** The credential id, base64url. */
  readonly id: string
  readonly privateKey: webcrypto.JsonWebKey
  readonly counter: number
}

export interface CeremonyOptions {
  /** The page's origin the browser reports in `clientDataJSON`. */
  readonly origin: string
  /** Whether the authenticator checked the person (PIN, biometrics): the UV flag. Default true. */
  readonly userVerified?: boolean
  /** The signature counter to report; by default one more than the last. */
  readonly counter?: number
}

/** The JSON a browser posts for a credential (`PublicKeyCredential.toJSON()`). */
export interface CredentialJSON {
  readonly id: string
  readonly rawId: string
  readonly type: "public-key"
  readonly response: Record<string, unknown>
  readonly clientExtensionResults: Record<string, never>
  readonly authenticatorAttachment: "platform"
}

const FLAG_USER_PRESENT = 0x01
const FLAG_USER_VERIFIED = 0x04
const FLAG_ATTESTED_DATA = 0x40
const ES256 = { name: "ECDSA", namedCurve: "P-256" } as const

const base64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url")
const fromBase64url = (text: string) => new Uint8Array(Buffer.from(text, "base64url"))

const concat = (...parts: ReadonlyArray<Uint8Array>) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

const sha256 = async (bytes: Uint8Array<ArrayBuffer>) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))

const uint32 = (value: number) => {
  const out = new Uint8Array(4)
  new DataView(out.buffer).setUint32(0, value)
  return out
}

type Cbor = number | string | Uint8Array | ReadonlyMap<Cbor, Cbor>

const cborHead = (major: number, length: number) => {
  if (length < 24) return Uint8Array.of((major << 5) | length)
  if (length < 0x100) return Uint8Array.of((major << 5) | 24, length)
  if (length < 0x10000) return Uint8Array.of((major << 5) | 25, length >> 8, length & 0xff)
  return concat(Uint8Array.of((major << 5) | 26), uint32(length))
}

/** Definite-length CBOR of the few kinds WebAuthn uses: integers, text, bytes and maps. */
const cbor = (value: Cbor): Uint8Array => {
  if (typeof value === "number") return value >= 0 ? cborHead(0, value) : cborHead(1, -1 - value)
  if (typeof value === "string") {
    const text = new TextEncoder().encode(value)
    return concat(cborHead(3, text.length), text)
  }
  if (value instanceof Uint8Array) return concat(cborHead(2, value.length), value)
  const entries = [...value].flatMap(([key, item]) => [cbor(key), cbor(item)])
  return concat(cborHead(5, value.size), ...entries)
}

/** WebAuthn wants ES256 signatures DER-encoded; WebCrypto gives `r || s`. */
const derSignature = (raw: Uint8Array) => {
  const integer = (half: Uint8Array) => {
    let start = 0
    while (start < half.length - 1 && half[start] === 0) start++
    const trimmed = half.slice(start)
    const body = (trimmed[0] ?? 0) & 0x80 ? concat(Uint8Array.of(0), trimmed) : trimmed
    return concat(Uint8Array.of(0x02, body.length), body)
  }
  const sequence = concat(integer(raw.slice(0, 32)), integer(raw.slice(32)))
  return concat(Uint8Array.of(0x30, sequence.length), sequence)
}

const clientData = (type: "webauthn.create" | "webauthn.get", challenge: string, origin: string) =>
  new TextEncoder().encode(JSON.stringify({ type, challenge, origin, crossOrigin: false }))

export class SoftPasskey {
  private constructor(
    readonly credentialId: Uint8Array,
    private readonly privateKey: CryptoKey,
    private readonly publicKey: CryptoKey | null,
    /** The last signature counter this authenticator reported. */
    public counter: number,
  ) {}

  static async create(): Promise<SoftPasskey> {
    const keys = await crypto.subtle.generateKey(ES256, true, ["sign", "verify"])
    return new SoftPasskey(
      crypto.getRandomValues(new Uint8Array(16)),
      keys.privateKey,
      keys.publicKey,
      0,
    )
  }

  /** A passkey kept with `save`; it can sign in, not register again. */
  static async restore(saved: SavedPasskey): Promise<SoftPasskey> {
    const privateKey = await crypto.subtle.importKey("jwk", saved.privateKey, ES256, true, ["sign"])
    return new SoftPasskey(fromBase64url(saved.id), privateKey, null, saved.counter)
  }

  get id(): string {
    return base64url(this.credentialId)
  }

  async save(): Promise<SavedPasskey> {
    return {
      id: this.id,
      privateKey: await crypto.subtle.exportKey("jwk", this.privateKey),
      counter: this.counter,
    }
  }

  private async authenticatorData(rpId: string, ceremony: CeremonyOptions, extra?: Uint8Array) {
    const flags =
      FLAG_USER_PRESENT |
      (ceremony.userVerified === false ? 0 : FLAG_USER_VERIFIED) |
      (extra === undefined ? 0 : FLAG_ATTESTED_DATA)
    return concat(
      await sha256(new TextEncoder().encode(rpId)),
      Uint8Array.of(flags),
      uint32(ceremony.counter ?? this.counter),
      ...(extra === undefined ? [] : [extra]),
    )
  }

  private credential(response: Record<string, unknown>): CredentialJSON {
    return {
      id: this.id,
      rawId: this.id,
      type: "public-key",
      response,
      clientExtensionResults: {},
      authenticatorAttachment: "platform",
    }
  }

  /** Answers `navigator.credentials.create` for the server's registration options. */
  async register(
    options: { readonly challenge: string; readonly rp: { readonly id?: string } },
    ceremony: CeremonyOptions,
  ): Promise<CredentialJSON> {
    if (this.publicKey === null) throw new Error("a restored passkey cannot register again")
    const jwk = await crypto.subtle.exportKey("jwk", this.publicKey)
    const coseKey = cbor(
      new Map<Cbor, Cbor>([
        [1, 2], // kty: EC2
        [3, -7], // alg: ES256
        [-1, 1], // crv: P-256
        [-2, fromBase64url(jwk.x ?? "")],
        [-3, fromBase64url(jwk.y ?? "")],
      ]),
    )
    const attested = concat(
      new Uint8Array(16), // AAGUID: none
      Uint8Array.of(this.credentialId.length >> 8, this.credentialId.length & 0xff),
      this.credentialId,
      coseKey,
    )
    const rpId = options.rp.id ?? new URL(ceremony.origin).hostname
    const authData = await this.authenticatorData(rpId, ceremony, attested)
    return this.credential({
      clientDataJSON: base64url(clientData("webauthn.create", options.challenge, ceremony.origin)),
      attestationObject: base64url(
        cbor(
          new Map<Cbor, Cbor>([
            ["fmt", "none"],
            ["attStmt", new Map()],
            ["authData", authData],
          ]),
        ),
      ),
      transports: ["internal"],
    })
  }

  /** Answers `navigator.credentials.get` for the server's sign-in options. */
  async assert(
    options: { readonly challenge: string; readonly rpId?: string },
    ceremony: CeremonyOptions,
  ): Promise<CredentialJSON> {
    const counter = ceremony.counter ?? this.counter + 1
    const rpId = options.rpId ?? new URL(ceremony.origin).hostname
    const authData = await this.authenticatorData(rpId, { ...ceremony, counter })
    const data = clientData("webauthn.get", options.challenge, ceremony.origin)
    const signed = concat(authData, await sha256(data))
    const raw = new Uint8Array(
      await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, this.privateKey, signed),
    )
    this.counter = Math.max(this.counter, counter)
    return this.credential({
      clientDataJSON: base64url(data),
      authenticatorData: base64url(authData),
      signature: base64url(derSignature(raw)),
    })
  }
}
