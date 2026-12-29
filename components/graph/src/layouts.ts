/**
 * A person's saved layouts: a name, a graph's filters (as its address gives them) and where its
 * nodes were placed. They are theirs alone; another person's layout answers like a missing one.
 * Positions are kept and given back only for what the person may read at that moment, so a layout
 * never names an item, or a tag, they lost.
 */
import type { ServerHost } from "@audit/component-sdk/server"
import { GRAPH_MAX_NODES } from "./graph.ts"
import { invalid, isRecord, isUuid, notFound } from "./http.ts"
import { FILTER_KEYS, parseGraphQuery } from "./query.ts"

export type Positions = Readonly<Record<string, readonly [number, number]>>

export interface LayoutInput {
  readonly name: string
  readonly filters: Readonly<Record<string, string>>
  readonly positions: Positions
}

const checkName = (value: unknown) => {
  if (typeof value !== "string" || value.trim().length < 1 || value.trim().length > 100) {
    throw invalid("name", "is 1 to 100 characters")
  }
  return value.trim()
}

/** Filters as a graph's address takes them, checked by the same rules. */
const checkFilters = (value: unknown) => {
  if (!isRecord(value)) throw invalid("filters", "is an object")
  const filters: Record<string, string> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (!(FILTER_KEYS as ReadonlyArray<string>).includes(key)) {
      throw invalid("filters", `has an unknown key: ${key}`)
    }
    if (typeof entry !== "string") throw invalid("filters", `${key} is not text`)
    filters[key] = entry
  }
  parseGraphQuery(new URLSearchParams(filters), { depth: 1, types: [] })
  return filters
}

const NODE_KEY = /^(?:tag:.{1,200}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i

const checkPositions = (value: unknown): Positions => {
  if (!isRecord(value)) throw invalid("positions", "is an object")
  const entries = Object.entries(value)
  if (entries.length > GRAPH_MAX_NODES) {
    throw invalid("positions", `holds at most ${GRAPH_MAX_NODES} nodes`)
  }
  for (const [key, point] of entries) {
    if (
      !NODE_KEY.test(key) ||
      !Array.isArray(point) ||
      point.length !== 2 ||
      !point.every((n) => typeof n === "number" && Number.isFinite(n))
    ) {
      throw invalid("positions", "maps node ids to [x, y]")
    }
  }
  return value as Positions
}

export const checkLayout = (body: unknown): LayoutInput => {
  if (!isRecord(body)) throw invalid("body", "is an object")
  return {
    name: checkName(body["name"]),
    filters: checkFilters(body["filters"] ?? {}),
    positions: checkPositions(body["positions"] ?? {}),
  }
}

export const checkLayoutPatch = (body: unknown): Partial<LayoutInput> => {
  if (!isRecord(body)) throw invalid("body", "is an object")
  return {
    ...(body["name"] === undefined ? {} : { name: checkName(body["name"]) }),
    ...(body["filters"] === undefined ? {} : { filters: checkFilters(body["filters"]) }),
    ...(body["positions"] === undefined ? {} : { positions: checkPositions(body["positions"]) }),
  }
}

interface LayoutRow {
  readonly id: string
  readonly project_id: string | null
  readonly name: string
  readonly filters: Record<string, string>
  readonly positions: Record<string, [number, number]>
  readonly updated_at: Date
}

export const createLayouts = (host: ServerHost) => {
  /** The positions of nodes the person may read now: items they read, tags such items carry. */
  const readablePositions = async (userId: string, positions: Positions): Promise<Positions> => {
    const keys = Object.keys(positions)
    const itemIds = keys.filter((key) => !key.startsWith("tag:"))
    const tagPaths = keys.flatMap((key) => (key.startsWith("tag:") ? [key.slice(4)] : []))
    const kept = new Set<string>(
      itemIds.length === 0 ? [] : await host.items.readable(userId, itemIds),
    )
    for (let start = 0; start < tagPaths.length; start += 100) {
      const paths = tagPaths.slice(start, start + 100)
      for (const row of await host.tags.items(userId, paths, GRAPH_MAX_NODES)) {
        kept.add(`tag:${row.path}`)
      }
    }
    return Object.fromEntries(Object.entries(positions).filter(([key]) => kept.has(key)))
  }

  /** A project the person may not read answers like a missing one. */
  const checkProject = async (userId: string, projectId: string | null) => {
    if (projectId === null) return
    if (!isUuid(projectId)) throw invalid("projectId", "is not an id")
    const project = await host.items.get(userId, projectId)
    if (project === null || project.type !== "project") throw notFound()
  }

  const announce = (userId: string, layoutId: string) =>
    host.realtime.publish({ to: "user", userId }, "layouts", { layoutId })

  const own = async (userId: string, layoutId: string) => {
    if (!isUuid(layoutId)) throw notFound()
    const [row] = (await host.db.query(
      `select id, project_id, name, filters, positions, updated_at from layouts
       where id = $1 and user_id = $2`,
      [layoutId, userId],
    )) as ReadonlyArray<LayoutRow>
    if (row === undefined) throw notFound()
    await checkProject(userId, row.project_id)
    return row
  }

  return {
    /** The person's layouts of a project's graph (`null`: the workspace's), by name. */
    list: async (userId: string, projectId: string | null) => {
      await checkProject(userId, projectId)
      const rows = (await host.db.query(
        `select id, project_id, name, filters, updated_at from layouts
         where user_id = $1 and project_id is not distinct from $2
         order by lower(name), id`,
        [userId, projectId],
      )) as ReadonlyArray<Omit<LayoutRow, "positions">>
      return rows.map((row) => ({
        id: row.id,
        projectId: row.project_id,
        name: row.name,
        filters: row.filters,
        updatedAt: row.updated_at,
      }))
    },

    get: async (userId: string, layoutId: string) => {
      const row = await own(userId, layoutId)
      return {
        id: row.id,
        projectId: row.project_id,
        name: row.name,
        filters: row.filters,
        positions: await readablePositions(userId, row.positions),
        updatedAt: row.updated_at,
      }
    },

    create: async (userId: string, projectId: string | null, input: LayoutInput) => {
      await checkProject(userId, projectId)
      const [row] = (await host.db.query(
        `insert into layouts (user_id, project_id, name, filters, positions)
         values ($1, $2, $3, $4::jsonb, $5::jsonb) returning id`,
        [
          userId,
          projectId,
          input.name,
          JSON.stringify(input.filters),
          JSON.stringify(await readablePositions(userId, input.positions)),
        ],
      )) as ReadonlyArray<{ id: string }>
      const id = row?.id ?? ""
      await announce(userId, id)
      return id
    },

    update: async (userId: string, layoutId: string, patch: Partial<LayoutInput>) => {
      await own(userId, layoutId)
      const positions =
        patch.positions === undefined
          ? null
          : JSON.stringify(await readablePositions(userId, patch.positions))
      await host.db.query(
        `update layouts set name = coalesce($3, name),
           filters = coalesce($4::jsonb, filters), positions = coalesce($5::jsonb, positions),
           updated_at = now()
         where id = $1 and user_id = $2`,
        [
          layoutId,
          userId,
          patch.name ?? null,
          patch.filters === undefined ? null : JSON.stringify(patch.filters),
          positions,
        ],
      )
      await announce(userId, layoutId)
    },

    remove: async (userId: string, layoutId: string) => {
      await own(userId, layoutId)
      await host.db.query("delete from layouts where id = $1 and user_id = $2", [layoutId, userId])
      await announce(userId, layoutId)
    },
  }
}
