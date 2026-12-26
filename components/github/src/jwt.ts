/**
 * The app's own JSON Web Token (RS256, at most 10 minutes), signed with the private key GitHub
 * gave at registration. It mints installation tokens and reads the delivery log.
 */
import { createPrivateKey, sign } from "node:crypto"

const base64url = (value: string | Buffer) => Buffer.from(value).toString("base64url")

export const appJwt = (clientId: string, pem: string, now: number): string => {
  const seconds = Math.floor(now / 1000)
  // Issued a minute early and valid for nine: GitHub refuses a token whose clock runs ahead.
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))
  const payload = base64url(
    JSON.stringify({ iat: seconds - 60, exp: seconds + 540, iss: clientId }),
  )
  const signature = sign("sha256", Buffer.from(`${header}.${payload}`), createPrivateKey(pem))
  return `${header}.${payload}.${base64url(signature)}`
}
