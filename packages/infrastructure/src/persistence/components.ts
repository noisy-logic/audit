/**
 * Installed components (`components`, with their package bytes) and their sealed secrets
 * (`component_secrets`), as the app login sees them.
 */
import { ComponentStore, type StoredComponent } from "@audit/application/components/ports"
import { componentSecrets, components } from "@audit/db/schema"
import type { ComponentId, ComponentManifest } from "@audit/domain/components/manifest"
import type { UserId } from "@audit/domain/ids"
import { and, asc, eq, sql } from "drizzle-orm"
import { Effect, Layer } from "effect"
import { Db } from "../database.ts"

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
}

type Row = Omit<typeof components.$inferSelect, "package">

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
      findSecret: (id, name) =>
        db
          .select({ ciphertext: componentSecrets.ciphertext, nonce: componentSecrets.nonce })
          .from(componentSecrets)
          .where(and(eq(componentSecrets.componentId, id), eq(componentSecrets.name, name)))
          .pipe(
            Effect.map(([row]) => row),
            Effect.orDie,
          ),
      saveSecret: (id, name, sealed) =>
        db
          .insert(componentSecrets)
          .values({ componentId: id, name, ...sealed })
          .onConflictDoUpdate({
            target: [componentSecrets.componentId, componentSecrets.name],
            set: { ...sealed, updatedAt: sql`now()` },
          })
          .pipe(Effect.asVoid, Effect.orDie),
      deleteSecret: (id, name) =>
        db
          .delete(componentSecrets)
          .where(and(eq(componentSecrets.componentId, id), eq(componentSecrets.name, name)))
          .pipe(Effect.asVoid, Effect.orDie),
      lockSecrets: () =>
        db
          .select()
          .from(componentSecrets)
          .for("update")
          .pipe(
            Effect.map((rows) =>
              rows.map((row) => ({
                componentId: row.componentId as ComponentId,
                name: row.name,
                sealed: { ciphertext: row.ciphertext, nonce: row.nonce },
              })),
            ),
            Effect.orDie,
          ),
    })
  }),
)
