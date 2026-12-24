/**
 * Signed, expiring URLs for images inside a message document. The document is shown in a sandboxed
 * iframe with an opaque origin, which sends no session cookie, so these routes are hooks that
 * trust the signature instead; each token names the person and message it was made for.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import type { ComponentSecrets } from "@audit/component-sdk/server"

export type ImageToken =
  | {
      readonly kind: "cid"
      readonly userId: string
      readonly messageId: string
      readonly attachmentId: string
    }
  | {
      readonly kind: "remote"
      readonly userId: string
      readonly messageId: string
      readonly url: string
    }

const SECRET = "image-url-key"

/** The signing key, created on first use and kept in the component's secrets. */
export const signingKey = async (secrets: ComponentSecrets): Promise<Buffer> => {
  const stored = await secrets.get(SECRET)
  if (stored !== null) return Buffer.from(stored, "base64")
  const key = randomBytes(32)
  await secrets.set(SECRET, key.toString("base64"))
  return key
}

export const signToken = (key: Buffer, token: ImageToken, expiresAt: Date): string => {
  const payload = Buffer.from(
    JSON.stringify({ ...token, exp: Math.floor(expiresAt.getTime() / 1000) }),
  ).toString("base64url")
  const mac = createHmac("sha256", key).update(payload).digest("base64url")
  return `${payload}.${mac}`
}

/** The token's content when its signature holds and it has not expired; null otherwise. */
export const verifyToken = (key: Buffer, value: string, now: Date): ImageToken | null => {
  const [payload, mac, extra] = value.split(".")
  if (payload === undefined || mac === undefined || extra !== undefined || value.length > 8192)
    return null
  const expected = createHmac("sha256", key).update(payload).digest()
  const given = Buffer.from(mac, "base64url")
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString()) as ImageToken & {
      exp: number
    }
    if (typeof data.exp !== "number" || data.exp * 1000 < now.getTime()) return null
    const { exp: _exp, ...token } = data
    return token
  } catch {
    return null
  }
}
