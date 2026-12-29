/**
 * The actions of any entity, as data: id, label, icon, the condition that shows, disables or
 * confirms it, and the request it runs. The interface draws the menu (context menu, row menu,
 * command palette), runs the queries a kind reads once the menu opens (`taskActionQueries`,
 * `docActionQueries`, `folderActionQueries`, the session) and passes their state in `data`.
 * Features add the actions of their own kinds with `registerWebFeature` (`actions`).
 */
import { t } from "@lingui/core/macro"
import type { Me } from "@audit/domain/identity/schema"
import { ACTION_PLACES, type ActionPlace, type OpenItem } from "@audit/component-sdk/web"
import { entityHref } from "../entity-links.ts"
import { openContext } from "../extensions/open-context.ts"
import type * as TextActions from "../extensions/text-actions.ts"
import { channelActions, messageActions } from "./chat.ts"
import { type DocActionData, docActions } from "./docs.ts"
import { type FolderActionData, folderActions } from "./folders.ts"
import { memberActions } from "./members.ts"
import { notificationActions } from "./notifications.ts"
import { offeredActionsChanged } from "./offered-change.ts"
import { projectActions } from "./projects.ts"
import { type ActionContext, absoluteHref, copyText, go } from "./run.ts"
import { type TaskActionData, taskActions } from "./tasks.ts"
import type { ActionGroup, EntityAction, EntityTarget, FeatureTargets, TargetOf } from "./types.ts"

/**
 * Actions for a mention or wikilink chip, derived from its resolved reference, or for a plain
 * link to a page (a tag): Open and Copy link, and Copy reference for a task.
 */
export const linkActions = (
  context: ActionContext,
  target: TargetOf<"entity"> | TargetOf<"link">,
): ReadonlyArray<ActionGroup> => {
  const href =
    target.kind === "link"
      ? target.href
      : (target.linkHref ??
        entityHref(target.ref) ??
        (target.ref.restricted || target.ref.deleted ? undefined : target.href))
  if (href === undefined) return []
  const ref = target.kind === "entity" ? target.ref.ref : undefined
  return [
    [{ id: "open", label: t`Open`, icon: "external-link", run: () => go(context, href) }],
    [
      {
        id: "copy-link",
        label: t`Copy link`,
        icon: "copy",
        run: () => copyText(absoluteHref(href), t`Link copied`),
      },
      ...(ref === undefined
        ? []
        : [
            {
              id: "copy-ref",
              label: t`Copy reference`,
              run: () => copyText(ref, t`Reference copied`),
            },
          ]),
    ],
  ]
}

/** What the action lists read beyond their target; only the kinds that need it are filled. */
export interface EntityActionData {
  readonly me: Me | undefined
  readonly task?: TaskActionData
  readonly doc?: Omit<DocActionData, "me">
  readonly folder?: Omit<FolderActionData, "me">
}

/** The actions of a feature's target kind. */
export type TargetActions<Target> = (
  context: ActionContext,
  target: Target,
  data: EntityActionData,
) => ReadonlyArray<ActionGroup>

/** A feature's actions by the target kinds it declared in `FeatureTargets`. */
export type FeatureActions = {
  readonly [Kind in keyof FeatureTargets]?: TargetActions<FeatureTargets[Kind]>
}

const featureActions = new Map<string, TargetActions<never>>()

/**
 * Adds a feature's actions by target kind until the returned function is called.
 * `registerWebFeature` calls it.
 */
export const registerFeatureActions = (actions: FeatureActions): (() => void) => {
  const added = Object.entries(actions) as Array<[string, TargetActions<never>]>
  if (added.length === 0) return () => {}
  for (const [kind, list] of added) featureActions.set(kind, list)
  offeredActionsChanged()
  return () => {
    for (const [kind, list] of added)
      if (featureActions.get(kind) === list) featureActions.delete(kind)
    offeredActionsChanged()
  }
}

/** An entry a feature adds to the menu of every target of some kinds (an installed component's). */
export interface FeatureMenuEntry {
  /** Unique among every feature's entries: `<feature>:<entry>`. */
  readonly id: string
  /** Target kinds whose menu lists it: `task`, `doc`, a feature's own kind. */
  readonly on: ReadonlyArray<string>
  /** Translated when called. */
  readonly label: () => string
  readonly run: (target: { readonly kind: string; readonly id: string }) => void
}

let menuEntries: ReadonlyArray<FeatureMenuEntry> = []

/** Adds menu entries until the returned function is called. `registerWebFeature` calls it. */
export const registerFeatureMenuEntries = (
  entries: ReadonlyArray<FeatureMenuEntry>,
): (() => void) => {
  if (entries.length === 0) return () => {}
  // A menu built before a component's code came (a card's, opened at once after a load) gets
  // its entries as they come, and loses them as they go.
  menuEntries = [...menuEntries, ...entries]
  offeredActionsChanged()
  return () => {
    menuEntries = menuEntries.filter((entry) => !entries.includes(entry))
    offeredActionsChanged()
  }
}

// Components' actions (`contributes.actions`) come from a registry the first menu that lists them
// loads (`offeredActionsChange` says when): a page shows without its code.
let registry: typeof TextActions | undefined
let asked = false

/**
 * The components' actions offered on `place` now, each run on `item` with the project open then;
 * none until their registry is in. A menu lists them last.
 */
export const offeredActions = (place: ActionPlace, item: OpenItem): ReadonlyArray<EntityAction> => {
  if (registry === undefined) {
    if (!asked) {
      asked = true
      import("../extensions/text-actions.ts").then(
        (loaded) => {
          registry = loaded
          loaded.featureActions.subscribe(offeredActionsChanged)
          offeredActionsChanged()
        },
        () => (asked = false),
      )
    }
    return []
  }
  return registry.actionsFor(registry.featureActions.get(), place).map((action) => ({
    id: action.id,
    label: action.label(),
    componentIcon: action.icon,
    run: () => action.run({ place, item, project: openContext.get().project, field: null }),
  }))
}

/** The id a target's menu entries receive: the item it is about, whatever its kind's shape. */
const targetId = (target: EntityTarget): string | undefined => {
  const value = target as unknown as Readonly<Record<string, unknown>>
  if (typeof value.id === "string") return value.id
  const inner = value[target.kind]
  return typeof inner === "object" &&
    inner !== null &&
    "id" in inner &&
    typeof inner.id === "string"
    ? inner.id
    : undefined
}

/** The name a target's menu shows it by, for a component's action. */
const targetTitle = (target: EntityTarget): string => {
  const value = target as unknown as Readonly<Record<string, unknown>>
  const inner = value[target.kind]
  for (const candidate of [value, inner]) {
    if (typeof candidate !== "object" || candidate === null) continue
    if ("title" in candidate && typeof candidate.title === "string") return candidate.title
    if ("name" in candidate && typeof candidate.name === "string") return candidate.name
  }
  return ""
}

/** The features' entries for `target`, and the actions offered on its kind, as one group. */
const featureEntriesFor = (target: EntityTarget): ReadonlyArray<ActionGroup> => {
  const id = targetId(target)
  if (id === undefined) return []
  const entries = menuEntries.filter((entry) => entry.on.includes(target.kind))
  const place = ACTION_PLACES.find((candidate) => candidate === target.kind)
  const actions =
    place === undefined
      ? []
      : offeredActions(place, { kind: target.kind, id, title: targetTitle(target) })
  if (entries.length === 0 && actions.length === 0) return []
  return [
    [
      ...entries.map((entry) => ({
        id: entry.id,
        label: entry.label(),
        run: () => entry.run({ kind: target.kind, id }),
      })),
      ...actions,
    ],
  ]
}

const NOTHING = { data: undefined, pending: false }

/** The action groups for `target`, the features' entries last. */
export const entityActions = (
  context: ActionContext,
  target: EntityTarget,
  data: EntityActionData,
): ReadonlyArray<ActionGroup> => [
  ...ownActions(context, target, data),
  ...featureEntriesFor(target),
]

const ownActions = (
  context: ActionContext,
  target: EntityTarget,
  data: EntityActionData,
): ReadonlyArray<ActionGroup> => {
  switch (target.kind) {
    case "task":
      return taskActions(context, target, data.task ?? { detail: NOTHING, members: NOTHING })
    case "doc":
      return docActions(context, target, {
        ...(data.doc ?? { detail: NOTHING, tree: NOTHING }),
        me: data.me,
      })
    case "folder":
      return folderActions(context, target, {
        ...(data.folder ?? { detail: NOTHING, tree: NOTHING }),
        me: data.me,
      })
    case "project":
      return projectActions(context, target)
    case "channel":
      return channelActions(context, target)
    case "message":
      return messageActions(context, target, data.me)
    case "member":
      return memberActions(context, target, data.me)
    case "notification":
      return notificationActions(context, target)
    case "entity":
    case "link":
      return linkActions(context, target)
    default: {
      // A feature's kind (`never` while no feature declares one): its actions take its target.
      const feature: { readonly kind: string } = target
      return featureActions.get(feature.kind)?.(context, target as never, data) ?? []
    }
  }
}
