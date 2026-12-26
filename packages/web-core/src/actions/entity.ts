/**
 * The actions of any entity, as data: id, label, icon, the condition that shows, disables or
 * confirms it, and the request it runs. The interface draws the menu (context menu, row menu,
 * command palette), runs the queries a kind reads once the menu opens (`taskActionQueries`,
 * `docActionQueries`, `folderActionQueries`, the session) and passes their state in `data`.
 * Features add the actions of their own kinds with `registerWebFeature` (`actions`).
 */
import { t } from "@lingui/core/macro"
import type { Me } from "@audit/domain/identity/schema"
import { entityHref } from "../entity-links.ts"
import { channelActions, messageActions } from "./chat.ts"
import { type DocActionData, docActions } from "./docs.ts"
import { type FolderActionData, folderActions } from "./folders.ts"
import { memberActions } from "./members.ts"
import { notificationActions } from "./notifications.ts"
import { projectActions } from "./projects.ts"
import { type ActionContext, absoluteHref, copyText, go } from "./run.ts"
import { type TaskActionData, taskActions } from "./tasks.ts"
import type { ActionGroup, EntityTarget, FeatureTargets, TargetOf } from "./types.ts"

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
  for (const [kind, list] of added) featureActions.set(kind, list)
  return () => {
    for (const [kind, list] of added)
      if (featureActions.get(kind) === list) featureActions.delete(kind)
  }
}

const NOTHING = { data: undefined, pending: false }

/** The action groups for `target`. */
export const entityActions = (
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
