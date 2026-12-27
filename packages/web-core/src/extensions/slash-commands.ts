/**
 * Slash commands features add to the doc editor (`registerWebFeature`, `slashCommands`), such as
 * an installed component's. Each gives Markdown the editor inserts at the cursor; the editor
 * lists them after its own while they are registered.
 */
import { createStore, type Readable } from "../store.ts"

export interface FeatureSlashCommand {
  /** Unique among every feature's commands: `<feature>:<command>`. */
  readonly key: string
  /** Translated when called. */
  readonly title: () => string
  readonly keywords: ReadonlyArray<string>
  /** Markdown to insert, or `null` to insert nothing. */
  readonly markdown: () => Promise<string | null>
}

const commands = createStore<ReadonlyArray<FeatureSlashCommand>>([])

export const featureSlashCommands: Readable<ReadonlyArray<FeatureSlashCommand>> = commands

/** Adds slash commands until the returned function is called. `registerWebFeature` calls it. */
export const registerFeatureSlashCommands = (
  added: ReadonlyArray<FeatureSlashCommand>,
): (() => void) => {
  if (added.length === 0) return () => {}
  commands.set([...commands.get(), ...added])
  return () => commands.set(commands.get().filter((command) => !added.includes(command)))
}
