/**
 * Commands features add to the palette (`registerWebFeature`, `commands`), such as an installed
 * component's. The palette lists them beside the workspace's own while they are registered.
 */
import { createStore, type Readable } from "../store.ts"

export interface FeatureCommand {
  /** Unique among every feature's commands: `<feature>:<command>`. */
  readonly id: string
  /** Translated when called. */
  readonly label: () => string
  /** A Lucide icon name; the interface draws a generic one for names it does not know. */
  readonly icon?: string
  readonly keywords?: ReadonlyArray<string>
  /** Shown beside the label (`G M`). */
  readonly shortcut?: string
  readonly run: () => void
}

const commands = createStore<ReadonlyArray<FeatureCommand>>([])

export const featureCommands: Readable<ReadonlyArray<FeatureCommand>> = commands

/** Adds commands until the returned function is called. `registerWebFeature` calls it. */
export const registerFeatureCommands = (added: ReadonlyArray<FeatureCommand>): (() => void) => {
  if (added.length === 0) return () => {}
  commands.set([...commands.get(), ...added])
  return () => commands.set(commands.get().filter((command) => !added.includes(command)))
}
