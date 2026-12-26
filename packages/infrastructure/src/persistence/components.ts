/**
 * Installed components (`components`, with their package bytes) and their sealed secrets
 * (`component_secrets`), as the app login sees them.
 */
import {
  ComponentStore,
  type SecretSlot,
  type SettingsOwner,
  type StoredComponent,
} from "@audit/application/components/ports"
import {
  componentDelegations,
  componentSecrets,
  componentSettings,
  components,
} from "@audit/db/schema"
import type { ComponentId, ComponentManifest } from "@audit/domain/components/manifest"
import type { UserId } from "@audit/domain/ids"
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm"
import { Effect, Layer } from "effect"
import { Db } from "../database.ts"

const slotIs = (slot: SecretSlot) =>
  and(
    eq(componentSecrets.componentId, slot.componentId),
    slot.userId === null
      ? isNull(componentSecrets.userId)
      : eq(componentSecrets.userId, slot.userId),
    eq(componentSecrets.name, slot.name),
  )

const settingsOf = (id: ComponentId, owner: SettingsOwner) =>
  and(
    eq(componentSettings.componentId, id),
    eq(componentSettings.scope, owner.scope),
    owner.scope === "user"
      ? eq(componentSettings.userId, owner.userId)
      : isNull(componentSettings.userId),
    owner.scope === "project"
      ? eq(componentSettings.projectId, owner.projectId)
      : isNull(componentSettings.projectId),
  )

const columns = {
  id: components.id,
  version: components.version,
  name: components.name,
  manifest: components.manifest,
  sha256: components.sha256,
  size: components.size,
  status: components.status,
  lastError: components.lastError,
  source: components.source,
  installedBy: components.installedBy,
  installedAt: components.installedAt,
  updatedAt: components.updatedAt,
  adoptedAt: components.adoptedAt,
}

type Row = Omit<typeof components.$inferSelect, "package" | "adoptionRecorded">

const toStored = (row: Row): StoredComponent => ({
  ...row,
  id: row.id as ComponentId,
  // Checked against the manifest schema when the package was installed.
  manifest: row.manifest as unknown as ComponentManifest,
  installedBy: row.installedBy as UserId | null,
})

export const ComponentStoreLive = Layer.effect(
  ComponentStore,
  Effect.gen(function* () {
    const db = yield* Db
    const select = () => db.select(columns).from(components)
    return ComponentStore.of({
      list: () =>
        select()
          .orderBy(asc(components.id))
          .pipe(
            Effect.map((rows) => rows.map(toStored)),
            Effect.orDie,
          ),
      find: (id) =>
        select()
          .where(eq(components.id, id))
          .pipe(
            Effect.map(([row]) => (row === undefined ? undefined : toStored(row))),
            Effect.orDie,
          ),
      lock: (id) =>
        select()
          .where(eq(components.id, id))
          .for("update")
          .pipe(
            Effect.map(([row]) => (row === undefined ? undefined : toStored(row))),
            Effect.orDie,
          ),
      readPackage: (id) =>
        db
          .select({ bytes: components.package })
          .from(components)
          .where(eq(components.id, id))
          .pipe(
            Effect.map(([row]) =>
              row?.bytes === null || row?.bytes === undefined
                ? undefined
                : new Uint8Array(row.bytes),
            ),
            Effect.orDie,
          ),
      savePackage: (row, status) => {
        const values = {
          version: row.manifest.version,
          name: row.manifest.name,
          manifest: row.manifest as unknown as Record<string, unknown>,
          package: Buffer.from(row.bytes),
          sha256: row.sha256,
          size: row.bytes.byteLength,
          status,
          lastError: null,
          source: row.source,
          installedBy: row.installedBy,
          updatedAt: new Date(),
        }
        return db
          .insert(components)
          .values({ id: row.manifest.id, ...values })
          .onConflictDoUpdate({ target: components.id, set: values })
          .pipe(Effect.asVoid, Effect.orDie)
      },
      takeUnrecordedAdoption: (id) =>
        db
          .update(components)
          .set({ adoptionRecorded: true })
          .where(and(eq(components.id, id), eq(components.adoptionRecorded, false)))
          .returning({ version: components.version, sha256: components.sha256 })
          .pipe(
            Effect.map(([row]) => row),
            Effect.orDie,
          ),
      setStatus: (id, status, lastError) =>
        db
          .update(components)
          .set({ status, lastError, updatedAt: new Date() })
          .where(eq(components.id, id))
          .pipe(Effect.asVoid, Effect.orDie),
      uninstall: (id) =>
        db
          .update(components)
          .set({ status: "uninstalled", package: null, lastError: null, updatedAt: new Date() })
          .where(eq(components.id, id))
          .pipe(Effect.asVoid, Effect.orDie),
      findSecret: (slot) =>
        db
          .select({ ciphertext: componentSecrets.ciphertext, nonce: componentSecrets.nonce })
          .from(componentSecrets)
          .where(slotIs(slot))
          .pipe(
            Effect.map(([row]) => row),
            Effect.orDie,
          ),
      saveSecret: (slot, sealed) =>
        db
          .insert(componentSecrets)
          .values({
            componentId: slot.componentId,
            userId: slot.userId,
            name: slot.name,
            ...sealed,
          })
          .onConflictDoUpdate({
            target: [componentSecrets.componentId, componentSecrets.userId, componentSecrets.name],
            set: { ...sealed, updatedAt: sql`now()` },
          })
          .pipe(Effect.asVoid, Effect.orDie),
      deleteSecret: (slot) =>
        db.delete(componentSecrets).where(slotIs(slot)).pipe(Effect.asVoid, Effect.orDie),
      lockSecrets: () =>
        db
          .select()
          .from(componentSecrets)
          .for("update")
          .pipe(
            Effect.map((rows) =>
              rows.map((row) => ({
                componentId: row.componentId as ComponentId,
                userId: row.userId as UserId | null,
                name: row.name,
                sealed: { ciphertext: row.ciphertext, nonce: row.nonce },
              })),
            ),
            Effect.orDie,
          ),
      readSettings: (id, owner) =>
        db
          .select({ key: componentSettings.key, value: componentSettings.value })
          .from(componentSettings)
          .where(settingsOf(id, owner))
          .pipe(
            Effect.map((rows) => Object.fromEntries(rows.map((row) => [row.key, row.value]))),
            Effect.orDie,
          ),
      writeSettings: (id, owner, values, updatedBy) =>
        Effect.gen(function* () {
          const entries = Object.entries(values)
          const cleared = entries.filter(([, value]) => value === null).map(([key]) => key)
          const set = entries.filter(([, value]) => value !== null)
          if (cleared.length > 0) {
            yield* db
              .delete(componentSettings)
              .where(and(settingsOf(id, owner), inArray(componentSettings.key, cleared)))
          }
          if (set.length > 0) {
            yield* db
              .insert(componentSettings)
              .values(
                set.map(([key, value]) => ({
                  componentId: id,
                  scope: owner.scope,
                  userId: owner.scope === "user" ? owner.userId : null,
                  projectId: owner.scope === "project" ? owner.projectId : null,
                  key,
                  value,
                  updatedBy,
                })),
              )
              .onConflictDoUpdate({
                target: [
                  componentSettings.componentId,
                  componentSettings.scope,
                  componentSettings.userId,
                  componentSettings.projectId,
                  componentSettings.key,
                ],
                set: {
                  value: sql`excluded.value`,
                  updatedBy: sql`excluded.updated_by`,
                  updatedAt: sql`now()`,
                },
              })
          }
        }).pipe(Effect.orDie),
      erasePerson: (userId) =>
        Effect.gen(function* () {
          const secrets = yield* db
            .delete(componentSecrets)
            .where(eq(componentSecrets.userId, userId))
            .returning({ name: componentSecrets.name })
          yield* db.delete(componentSettings).where(eq(componentSettings.userId, userId))
          yield* db.delete(componentDelegations).where(eq(componentDelegations.userId, userId))
          return secrets.length
        }).pipe(Effect.orDie),
      personSummary: (userId) =>
        Effect.gen(function* () {
          const secrets = yield* db
            .select({ componentId: componentSecrets.componentId, name: componentSecrets.name })
            .from(componentSecrets)
            .where(eq(componentSecrets.userId, userId))
          const settings = yield* db
            .select({
              componentId: componentSettings.componentId,
              key: componentSettings.key,
              value: componentSettings.value,
            })
            .from(componentSettings)
            .where(eq(componentSettings.userId, userId))
          const ids = [...new Set([...secrets, ...settings].map((row) => row.componentId))].sort()
          return ids.map((componentId) => ({
            componentId: componentId as ComponentId,
            secrets: secrets
              .filter((row) => row.componentId === componentId)
              .map((row) => row.name),
            settings: Object.fromEntries(
              settings
                .filter((row) => row.componentId === componentId)
                .map((row) => [row.key, row.value]),
            ),
          }))
        }).pipe(Effect.orDie),
    })
  }),
)
