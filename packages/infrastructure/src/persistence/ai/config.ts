/**
 * The AI settings singleton and provider accounts.
 */
import { AiConfigStore, type ProviderRecord } from "@audit/application/ai/ports"
import { aiProviders, aiSettings } from "@audit/db/schema"
import type { AiFeatureFlags } from "@audit/domain/ai/schema"
import type { AiProviderId } from "@audit/domain/ai/ids"
import type { WorkspaceRole } from "@audit/domain/roles"
import { and, asc, eq, isNotNull } from "drizzle-orm"
import { Effect, Layer } from "effect"
import { Db } from "../../database.ts"

const toRecord = (row: typeof aiProviders.$inferSelect): ProviderRecord => ({
  ...row,
  id: row.id as AiProviderId,
})

export const AiConfigStoreLive = Layer.effect(
  AiConfigStore,
  Effect.gen(function* () {
    const db = yield* Db
    return AiConfigStore.of({
      findSettings: db
        .select()
        .from(aiSettings)
        .where(eq(aiSettings.id, 1))
        .pipe(
          Effect.map(([row]) =>
            row === undefined
              ? undefined
              : {
                  enabled: row.enabled,
                  defaultProviderId: row.defaultProviderId as AiProviderId | null,
                  embeddingProviderId: row.embeddingProviderId as AiProviderId | null,
                  allowedRoles: row.allowedRoles as Array<WorkspaceRole>,
                  monthlyTokenBudget: row.monthlyTokenBudget,
                  conversationRetentionDays: row.conversationRetentionDays,
                  features: row.features as Partial<AiFeatureFlags>,
                  generativeUi: row.generativeUi,
                },
          ),
          Effect.orDie,
        ),
      saveSettings: (input) => {
        const values = {
          enabled: input.enabled,
          defaultProviderId: input.defaultProviderId,
          embeddingProviderId: input.embeddingProviderId,
          allowedRoles: [...input.allowedRoles],
          monthlyTokenBudget: input.monthlyTokenBudget,
          conversationRetentionDays: input.conversationRetentionDays,
          features: { ...input.features },
          generativeUi: input.generativeUi,
        }
        return db
          .insert(aiSettings)
          .values({ id: 1, ...values })
          .onConflictDoUpdate({
            target: aiSettings.id,
            set: { ...values, updatedAt: new Date() },
          })
          .pipe(Effect.asVoid, Effect.orDie)
      },
      findProvider: (providerId) =>
        db
          .select()
          .from(aiProviders)
          .where(eq(aiProviders.id, providerId))
          .pipe(
            Effect.map(([row]) => (row === undefined ? undefined : toRecord(row))),
            Effect.orDie,
          ),
      listProviders: db
        .select()
        .from(aiProviders)
        .orderBy(asc(aiProviders.name))
        .pipe(
          Effect.map((rows) => rows.map(toRecord)),
          Effect.orDie,
        ),
      insertProvider: (provider) =>
        db
          .insert(aiProviders)
          .values(provider)
          .returning()
          .pipe(
            Effect.orDie,
            Effect.flatMap(([row]) =>
              row === undefined ? Effect.die("insert returned no row") : Effect.succeed(row),
            ),
            Effect.map(toRecord),
          ),
      updateProvider: (providerId, changes) =>
        db
          .update(aiProviders)
          .set({ ...changes, updatedAt: new Date() })
          .where(eq(aiProviders.id, providerId))
          .returning()
          .pipe(
            Effect.map(([row]) => (row === undefined ? undefined : toRecord(row))),
            Effect.orDie,
          ),
      deleteProvider: (providerId) =>
        db
          .delete(aiProviders)
          .where(eq(aiProviders.id, providerId))
          .pipe(Effect.asVoid, Effect.orDie),
      listSealedKeys: db
        .select({
          id: aiProviders.id,
          ciphertext: aiProviders.keyCiphertext,
          nonce: aiProviders.keyNonce,
        })
        .from(aiProviders)
        .where(and(isNotNull(aiProviders.keyCiphertext), isNotNull(aiProviders.keyNonce)))
        .pipe(
          Effect.map((rows) =>
            rows.map((row) => ({
              id: row.id,
              sealed: { ciphertext: row.ciphertext ?? "", nonce: row.nonce ?? "" },
            })),
          ),
          Effect.orDie,
        ),
      updateSealedKey: (id, sealed) =>
        db
          .update(aiProviders)
          .set({ keyCiphertext: sealed.ciphertext, keyNonce: sealed.nonce })
          .where(eq(aiProviders.id, id))
          .pipe(Effect.asVoid, Effect.orDie),
    })
  }),
)
