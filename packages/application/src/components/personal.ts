/**
 * A person's data kept by components, for their deletion and their export. It works from what
 * each manifest declares (`contributes.personalData`) and from core's own tables, not from the
 * component's code, so it covers components that are disabled, failed or uninstalled but not yet
 * purged as well as running ones.
 */
import type { UserId } from "@audit/domain/ids"
import { Effect } from "effect"
import { ComponentData, ComponentStore } from "./ports.ts"

/** Every component whose schema still exists (purge drops the row with it). */
const componentsWithData = Effect.flatMap(ComponentStore, (store) => store.list())

/**
 * Deletes the rows of each component's declared `sessionlessAccess` tables that name `userId`
 * (a feed token), in the running transaction, whatever the component's state. Returns how many.
 */
export const withdrawComponentAccess = (userId: UserId) =>
  Effect.gen(function* () {
    const data = yield* ComponentData
    let rows = 0
    for (const component of yield* componentsWithData) {
      const tables = component.manifest.contributes?.sessionlessAccess ?? []
      if (tables.length > 0) rows += yield* data.erasePersonalRows(component.id, tables, userId)
    }
    return rows
  })

/**
 * Deletes what components keep for `userId`: their secrets (in every component, sealed for them
 * alone), settings and delegations, and the rows of each component's declared personal and
 * sessionless-access tables.
 */
export const erasePersonFromComponents = (userId: UserId) =>
  Effect.gen(function* () {
    const store = yield* ComponentStore
    const data = yield* ComponentData
    const secrets = yield* store.erasePerson(userId)
    let rows = 0
    for (const component of yield* componentsWithData) {
      const tables = component.manifest.contributes?.personalData ?? []
      if (tables.length > 0) rows += yield* data.erasePersonalRows(component.id, tables, userId)
    }
    rows += yield* withdrawComponentAccess(userId)
    return { secrets, rows }
  })

/**
 * What components keep for `userId`, for their export: the names of their secrets (never the
 * values), their settings and their rows in each declared personal table.
 */
export const componentsPersonalExport = (userId: UserId) =>
  Effect.gen(function* () {
    const store = yield* ComponentStore
    const data = yield* ComponentData
    const summaries = new Map(
      (yield* store.personSummary(userId)).map((summary) => [summary.componentId, summary]),
    )
    const exported: Array<{
      readonly componentId: string
      readonly secrets: ReadonlyArray<string>
      readonly settings: Readonly<Record<string, unknown>>
      readonly tables: Readonly<Record<string, ReadonlyArray<Record<string, unknown>>>>
    }> = []
    for (const component of yield* componentsWithData) {
      const tables = component.manifest.contributes?.personalData ?? []
      const rows = tables.length === 0 ? {} : yield* data.personalRows(component.id, tables, userId)
      const summary = summaries.get(component.id)
      const hasRows = Object.values(rows).some((list) => list.length > 0)
      if (summary === undefined && !hasRows) continue
      exported.push({
        componentId: component.id,
        // Secret settings are the host's own names; a person sees the field, not the slot.
        secrets: (summary?.secrets ?? []).map((name) =>
          name.replace(/^@setting:[a-z]*:[^:]*:/, ""),
        ),
        settings: summary?.settings ?? {},
        tables: rows,
      })
    }
    return exported
  })
