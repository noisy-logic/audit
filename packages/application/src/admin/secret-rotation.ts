/**
 * Re-encrypts every value sealed under the previous AUDIT_SECRET_KEY with the current one: the
 * values features keep in their own tables (`SealedValues`), the trail HMAC key, the workspace VAPID private key (purpose
 * `vapid`), component secrets (purpose `component:<id>`), sign-in providers' secret settings and Better Auth's TOTP secrets and
 * backup codes. One command, so one transaction: either every sealed value moves to the new key or
 * none does.
 */
import { ValidationError } from "@audit/domain/errors"
import { CurrentActor } from "@audit/domain/actor"
import { type Sealed, Secrets, type SecretsShape } from "../shared/secrets.ts"
import { Effect, Redacted, Schema } from "effect"
import * as Command from "../command.ts"
import { Contributions } from "../contributions.ts"
import { record } from "../trail.ts"
import { TRAIL_KEY_PURPOSE } from "../trail.ts"
import { AuthCipher, type AuthCipherShape } from "../identity/ports.ts"
import { AdminReads, AdminStore } from "./ports.ts"
import { componentSecretPurpose } from "../components/host.ts"
import { ComponentStore } from "../components/ports.ts"
import { AuthStore } from "../auth/ports.ts"
import { resealSettings } from "../auth/provider-settings.ts"

const VAPID_PURPOSE = "vapid"

const requireSystem = Effect.gen(function* () {
  const actor = yield* CurrentActor
  if (actor._tag !== "system") {
    return yield* new ValidationError({ message: "Secret rotation runs from the server CLI only" })
  }
})

/** Opens with the old key and reseals with the current one; a wrong old key fails clearly. */
const reseal = (
  old: SecretsShape,
  current: SecretsShape,
  purpose: string,
  sealed: Sealed,
  what: string,
) =>
  Effect.gen(function* () {
    const plaintext = yield* old.open(purpose, sealed).pipe(
      Effect.catchDefect(() =>
        Effect.fail(
          new ValidationError({
            message: `Could not open the ${what} with the previous secret; check the previous key`,
          }),
        ),
      ),
    )
    return yield* current.seal(purpose, Redacted.value(plaintext))
  })

/** Decrypts a 2FA value with the old secret and encrypts it with the current one. */
const reencrypt = (old: AuthCipherShape, current: AuthCipherShape, ciphertext: string) =>
  Effect.gen(function* () {
    const plaintext = yield* old.decrypt(ciphertext).pipe(
      Effect.catchDefect(() =>
        Effect.fail(
          new ValidationError({
            message:
              "Could not open a two-factor secret with the previous secret; check the previous key",
          }),
        ),
      ),
    )
    return yield* current.encrypt(plaintext)
  })

/** Rotates every sealed value from `previous` to the current AUDIT_SECRET_KEY. */
export const rotateSecrets = (previous: Redacted.Redacted<string>) =>
  Command.make("secrets.rotate", {
    input: Schema.Struct({}),
    output: Schema.Struct({
      /** What each feature's values are and how many moved. */
      sealed: Schema.Array(
        Schema.Struct({ key: Schema.String, label: Schema.String, count: Schema.Number }),
      ),
      vapid: Schema.Boolean,
      twoFactor: Schema.Number,
      componentSecrets: Schema.Number,
      providerSecrets: Schema.Number,
    }),
    authorize: () => requireSystem,
    run: () =>
      Effect.gen(function* () {
        const store = yield* AdminStore
        const reads = yield* AdminReads
        const current = yield* Secrets
        const authCurrent = yield* AuthCipher
        const old = current.withKey(previous)

        const contributed: Array<{ key: string; label: string; count: number }> = []
        for (const values of (yield* Contributions).all("sealedValues")) {
          const rows = yield* values.list
          for (const row of rows) {
            const sealed = yield* reseal(old, current, values.purpose, row.sealed, values.label)
            yield* values.update(row.id, sealed)
          }
          contributed.push({ key: values.key, label: values.label, count: rows.length })
        }

        // The trail HMAC key is sealed like the other values; a null key is generated later under
        // the current secret, so there is nothing to move.
        const trailKeyRow = yield* store.findTrailKey()
        if (trailKeyRow?.ciphertext != null && trailKeyRow.nonce != null) {
          const sealed = yield* reseal(
            old,
            current,
            TRAIL_KEY_PURPOSE,
            { ciphertext: trailKeyRow.ciphertext, nonce: trailKeyRow.nonce },
            "trail key",
          )
          yield* store.updateTrailKey(sealed)
        }

        const row = yield* reads.findWorkspace()
        const stored = (
          row?.settings as
            | { readonly vapid?: { readonly publicKey: string; readonly sealed: Sealed } }
            | undefined
        )?.vapid
        let vapid = false
        if (stored !== undefined) {
          const sealed = yield* reseal(
            old,
            current,
            VAPID_PURPOSE,
            stored.sealed,
            "VAPID private key",
          )
          const value = { publicKey: stored.publicKey, sealed }
          yield* store.updateVapid(value)
          vapid = true
        }

        const components = yield* ComponentStore
        const componentSecrets = yield* components.lockSecrets()
        for (const secret of componentSecrets) {
          const sealed = yield* reseal(
            old,
            current,
            componentSecretPurpose(secret),
            secret.sealed,
            `secret ${secret.name} of component ${secret.componentId}${secret.userId === null ? "" : ` for ${secret.userId}`}`,
          )
          yield* components.saveSecret(secret, sealed)
        }

        // Sign-in provider secrets (a client secret, a shared key), in the drafts and the active
        // configuration.
        const auth = yield* AuthStore
        const resealing = (purpose: string, sealed: Sealed, what: string) =>
          reseal(old, current, purpose, sealed, what)
        let providerSecrets = 0
        for (const draft of yield* auth.listProviderSettings()) {
          const resealed = yield* resealSettings(draft.provider, draft.settings, resealing)
          if (resealed.count === 0) continue
          yield* auth.replaceSettings(draft.provider, resealed.settings)
          providerSecrets += resealed.count
        }
        const state = yield* auth.lockState()
        const active = yield* resealSettings(state.provider, state.settings, resealing)
        if (active.count > 0) yield* auth.replaceSettings(null, active.settings)
        providerSecrets += active.count

        // Better Auth encrypts TOTP secrets and backup codes under the server secret too; left
        // behind, every 2FA user would be locked out after the rotation.
        const authOld = authCurrent.withKey(previous)
        const twoFactors = yield* store.lockTwoFactorSecrets()
        for (const enrolled of twoFactors) {
          const secret = yield* reencrypt(authOld, authCurrent, enrolled.secret)
          const backupCodes = yield* reencrypt(authOld, authCurrent, enrolled.backupCodes)
          yield* store.updateTwoFactorSecrets(enrolled.id, { secret, backupCodes })
        }

        const counts = {
          vapid,
          twoFactor: twoFactors.length,
          componentSecrets: componentSecrets.length,
          providerSecrets,
        }
        yield* record({
          action: "secret.rotated",
          details: {
            ...Object.fromEntries(contributed.map((values) => [values.key, values.count])),
            ...counts,
          },
        })
        return { sealed: contributed, ...counts }
      }),
  })
