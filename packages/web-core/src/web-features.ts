/**
 * The web half of a feature, registered in one call: where its pages sit in the navigation, what
 * its realtime messages do to the cache, where its item types and notification kinds open, the
 * actions of its own targets, the entries it adds to other items' menus, its palette commands,
 * shortcuts and slash commands, the views of tasks it keeps, its side view of the docs workspace
 * and its views of a project. Core asks these registries and names no feature: an installed
 * component's interface registers through here too (`extensions/host.ts`), and the returned
 * function takes it all away when the component is turned off or not available.
 */
import type { QueryKey } from "@tanstack/query-core"
import {
  type FeatureActions,
  type FeatureMenuEntry,
  registerFeatureActions,
  registerFeatureMenuEntries,
} from "./actions/entity.ts"
import { type ProjectView, registerProjectViews } from "./actions/projects.ts"
import { type DocsSideView, registerDocsSideViews } from "./docs/workspace-layout.ts"
import { type ItemRoute, registerItemRoutes } from "./entity-links.ts"
import { type NotificationRoute, registerNotificationRoutes } from "./inbox.ts"
import { type FeaturePanel, registerFeaturePanels } from "./extensions/panels.ts"
import { type FeatureAction, registerFeatureTextActions } from "./extensions/text-actions.ts"
import {
  type FeatureSlashCommand,
  registerFeatureSlashCommands,
} from "./extensions/slash-commands.ts"
import { type FeatureNavEntry, registerFeatureEntries } from "./navigation.ts"
import { type FeatureCommand, registerFeatureCommands } from "./palette/commands.ts"
import { type RealtimeFeature, registerRealtimeFeature } from "./realtime/cache.ts"
import { registerShortcut, type Shortcut } from "./shortcuts/keys.ts"
import { type FeatureTaskMarks, registerTaskMarks } from "./tasks/marks.ts"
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
  /** Entries in the menus of other targets (a task's, a doc's). */
  readonly menuEntries?: ReadonlyArray<FeatureMenuEntry>
  /** Palette commands. */
  readonly commands?: ReadonlyArray<FeatureCommand>
  readonly shortcuts?: ReadonlyArray<Shortcut>
  /** The doc editor's slash commands. */
  readonly slashCommands?: ReadonlyArray<FeatureSlashCommand>
  /** Signs on tasks' cards. */
  readonly taskMarks?: ReadonlyArray<FeatureTaskMarks>
  /** Panels of the whole app. */
  readonly panels?: ReadonlyArray<FeaturePanel>
  /** Actions on text, fields and items. */
  readonly textActions?: ReadonlyArray<FeatureAction>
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
    registerFeatureMenuEntries(feature.menuEntries ?? []),
    registerFeatureCommands(feature.commands ?? []),
    ...(feature.shortcuts ?? []).map(registerShortcut),
    registerFeatureSlashCommands(feature.slashCommands ?? []),
    registerTaskMarks(feature.taskMarks ?? []),
    registerFeaturePanels(feature.panels ?? []),
    registerFeatureTextActions(feature.textActions ?? []),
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
