/**
 * The web half of a feature, registered in one call: where its pages sit in the navigation, what
 * its realtime messages do to the cache, where its item types and notification kinds open, the
 * actions of its own targets, the views of tasks it keeps, its side view of the docs workspace and
 * its views of a project. Core asks these registries and names no feature. The built-in features
 * register at start (`registerBuiltInFeatures`); a component's interface, loaded at run time,
 * registers the same way and calls the returned function when the component is disabled.
 */
import type { QueryKey } from "@tanstack/query-core"
import { type FeatureActions, registerFeatureActions } from "./actions/entity.ts"
import { type ProjectView, registerProjectViews } from "./actions/projects.ts"
import { type DocsSideView, registerDocsSideViews } from "./docs/workspace-layout.ts"
import { type ItemRoute, registerItemRoutes } from "./entity-links.ts"
import { type NotificationRoute, registerNotificationRoutes } from "./inbox.ts"
import { type FeatureNavEntry, registerFeatureEntries } from "./navigation.ts"
import { type RealtimeFeature, registerRealtimeFeature } from "./realtime/cache.ts"
import { registerTaskViews } from "./tasks/queries.ts"

export interface WebFeature {
  /** Registering the same id again replaces the earlier registration. */
  readonly id: string
  /** Its destinations, each placed after its `after` entry. */
  readonly navigation?: ReadonlyArray<FeatureNavEntry>
  readonly realtime?: RealtimeFeature
  /** Where its item types open, by entity type: references, backlinks and links. */
  readonly items?: Readonly<Record<string, ItemRoute>>
  /** Where its notification kinds open from the inbox, by kind. */
  readonly notifications?: Readonly<Record<string, NotificationRoute>>
  /** The actions of the target kinds it declares in `FeatureTargets`. */
  readonly actions?: FeatureActions
  /** Query families of its views of tasks, refreshed whenever tasks change. */
  readonly taskViews?: ReadonlyArray<QueryKey>
  /** Views it adds to the docs workspace's right side pane. */
  readonly docsSideViews?: ReadonlyArray<DocsSideView>
  /** Views it adds to every project, offered in a project's menu. */
  readonly projectViews?: ReadonlyArray<ProjectView>
}

const registered = new Map<string, () => void>()

/** Registers everything `feature` adds; the returned function removes all of it again. */
export const registerWebFeature = (feature: WebFeature): (() => void) => {
  registered.get(feature.id)?.()
  const releases = [
    registerFeatureEntries(feature.navigation ?? []),
    ...(feature.realtime === undefined ? [] : [registerRealtimeFeature(feature.realtime)]),
    registerItemRoutes(feature.items ?? {}),
    registerNotificationRoutes(feature.notifications ?? {}),
    registerFeatureActions(feature.actions ?? {}),
    registerTaskViews(feature.taskViews ?? []),
    registerDocsSideViews(feature.docsSideViews ?? []),
    registerProjectViews(feature.projectViews ?? []),
  ]
  let done = false
  const release = () => {
    if (done) return
    done = true
    for (const undo of releases) undo()
    if (registered.get(feature.id) === release) registered.delete(feature.id)
  }
  registered.set(feature.id, release)
  return release
}
