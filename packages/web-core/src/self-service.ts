/**
 * The person's own sign-in settings the active provider serves (`OwnSecurity.selfServicePath`):
 * password, authenticator app and passkeys. Core passes these requests to the provider unchanged,
 * so they are plain JSON requests rather than typed API calls.
 */
import { ApiError } from "./api.ts"

export interface Passkey {
  readonly id: string
  readonly name?: string | null
  readonly createdAt: string
}

export interface TwoFactorStart {
  readonly totpURI: string
  readonly backupCodes: ReadonlyArray<string>
}

/** One request to the provider's page `endpoint` below `base`; refusals reject with `ApiError`. */
const ask = async <A>(base: string, endpoint: string, body?: unknown): Promise<A> => {
  let response: Response
  try {
    response = await fetch(`${base}${endpoint}`, {
      method: body === undefined ? "GET" : "POST",
      credentials: "same-origin",
      headers: body === undefined ? {} : { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  } catch (error) {
    throw new ApiError("RequestError", error)
  }
  if (!response.ok) {
    throw new ApiError(
      response.status === 401 || response.status === 403
        ? "Unauthorized"
        : response.status === 429
          ? "RateLimited"
          : response.status === 400
            ? "ValidationError"
            : "UnknownError",
      await response.text().catch(() => ""),
    )
  }
  const text = await response.text()
  return (text === "" ? null : JSON.parse(text)) as A
}

export const changePassword = (base: string, currentPassword: string, newPassword: string) =>
  ask<unknown>(base, "/change-password", {
    currentPassword,
    newPassword,
    revokeOtherSessions: true,
  })

export const startTwoFactor = (base: string, password: string) =>
  ask<TwoFactorStart>(base, "/two-factor/enable", { password })

export const confirmTwoFactor = (base: string, code: string) =>
  ask<unknown>(base, "/two-factor/verify-totp", { code })

export const disableTwoFactor = (base: string, password: string) =>
  ask<unknown>(base, "/two-factor/disable", { password })

export const newBackupCodes = (base: string, password: string) =>
  ask<{ readonly backupCodes: ReadonlyArray<string> }>(base, "/two-factor/generate-backup-codes", {
    password,
  })

export const listPasskeys = (base: string) =>
  ask<ReadonlyArray<Passkey> | null>(base, "/passkey/list-user-passkeys").then((list) => list ?? [])

export const deletePasskey = (base: string, id: string) =>
  ask<unknown>(base, "/passkey/delete-passkey", { id })

/**
 * Registers a passkey on this device: the provider's options, the browser's credential, then the
 * provider checks it. Resolves false when the person cancelled at the browser.
 */
export const addPasskey = async (base: string, name: string): Promise<boolean> => {
  const options = await ask<unknown>(base, "/passkey/generate-register-options")
  const parse = (
    PublicKeyCredential as unknown as {
      parseCreationOptionsFromJSON: (json: unknown) => PublicKeyCredentialCreationOptions
    }
  ).parseCreationOptionsFromJSON
  const credential = await navigator.credentials
    .create({ publicKey: parse(options) })
    .catch(() => null)
  if (credential === null) return false
  await ask<unknown>(base, "/passkey/verify-registration", {
    response: (credential as PublicKeyCredential).toJSON(),
    name,
  })
  return true
}

/** The secret an authenticator app needs, from its `otpauth://` address, for typing it in. */
export const totpSecret = (uri: string): string | null => {
  try {
    return new URL(uri).searchParams.get("secret")
  } catch {
    return null
  }
}
