/**
 * Project addresses: choosing a free slug for a new or renamed project and finding the project an
 * address names. The slug rules themselves are `@audit/domain/projects/slug`.
 */
import { NotFound } from "@audit/domain/errors"
import type { ProjectId } from "@audit/domain/ids"
import { readSlug } from "@audit/domain/projects/refs"
import { nextFreeSlug, SLUG_MAX, slugify } from "@audit/domain/projects/slug"
import { Effect } from "effect"
import { ProjectReads, ProjectStore } from "./ports.ts"
import { projectSummary } from "./read.ts"

/** Room `nextFreeSlug` may cut from a base for its `-n`: every candidate starts with the rest. */
const SUFFIX_ROOM = 10

/** First characters shared by every candidate `nextFreeSlug` can make from `base`. */
export const slugHead = (base: string) =>
  [...base]
    .slice(0, SLUG_MAX - SUFFIX_ROOM)
    .join("")
    .replace(/-+$/, "")

/**
 * The slug a project named `name` gets: `slugify(name)` or the next free of `-2`, `-3`… among the
 * other projects, deleted ones that can be restored included. An alias holding it is removed: the
 * project takes it. `except` is the project being renamed, whose own slug is free to keep.
 */
export const claimSlug = (name: string, except: ProjectId | null) =>
  Effect.gen(function* () {
    const store = yield* ProjectStore
    yield* store.lockSlugs
    const base = slugify(name)
    const taken = new Set(yield* store.listSlugsStartingWith(slugHead(base), except))
    const slug = nextFreeSlug(base, (candidate) => taken.has(candidate))
    yield* store.deleteAlias(slug)
    return slug
  })

/**
 * The project at an address as typed (any case, accents), for someone who may read it: its id and
 * canonical slug. An old slug leads there too, but only for them; for everyone else, as for an
 * address nobody has, the answer is `NotFound` naming what was asked.
 */
export const projectAt = (typed: string) =>
  Effect.gen(function* () {
    const reads = yield* ProjectReads
    const notFound = new NotFound({ entity: "project", id: typed })
    const slug = readSlug(typed)
    if (slug === null) return yield* notFound
    const found = yield* reads.findProjectBySlug(slug)
    if (found === undefined) return yield* notFound
    const summary = yield* projectSummary(found.projectId)
    if (summary.metadataOnly || summary.slug === null) return yield* notFound
    return { projectId: summary.id, slug: summary.slug }
  })
