import { chatRealtime } from "../chat/realtime.ts"
import { docsRealtime } from "../docs/realtime.ts"
import { componentsRealtime } from "../extensions/realtime.ts"
import { inboxRealtime } from "../inbox-realtime.ts"
import { tasksRealtime } from "../tasks/realtime.ts"
import { registerRealtimeFeature } from "./cache.ts"
import { coreRealtime } from "./core.ts"

/**
 * The app's own parts: the workspace core, tasks, docs, chat, the inbox and components. Features
 * bring theirs with `registerWebFeature` (`realtime`).
 */
export const BUILT_IN_REALTIME = [
  coreRealtime,
  tasksRealtime,
  docsRealtime,
  chatRealtime,
  inboxRealtime,
  componentsRealtime,
]

/** Registers the built-in parts; returns the function that removes them again. */
export const registerBuiltInRealtime = (): (() => void) => {
  const release = BUILT_IN_REALTIME.map(registerRealtimeFeature)
  return () => {
    for (const done of release) done()
  }
}
