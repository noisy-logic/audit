/**
 * Where the editor meets installed components, without naming any: the component runtime provides
 * one host (`ComponentBlockHost` and, optionally, a way to run a component's own slash commands),
 * and every editor draws component blocks and lists component commands through it. Without a host
 * the blocks show a plain placeholder with the component's name and only the blocks' own "insert"
 * commands are listed.
 */
import type { EnabledComponent } from "@audit/domain/components/schema"
import { createStore, type Readable } from "../store.ts"
import { blockComponent, type ComponentBlockHost } from "./component-blocks.ts"
import { knownComponents } from "../extensions/known.ts"
import { localized } from "../extensions/text.ts"

/** What running a component's slash command puts at the caret: a block of it, or text. */
export type ComponentInsert =
  | { readonly kind: "block"; readonly language: string; readonly source: string }
  | { readonly kind: "text"; readonly text: string }

/** The runtime's side of the editor: its block renderer and its slash commands. */
export interface ComponentEditorHost extends ComponentBlockHost {
  /**
   * Runs one of `component`'s declared slash commands (`contributes.slashCommands`); resolves to
   * what to insert, or `null` when the command inserted nothing (it opened a dialog, say).
   */
  readonly runSlashCommand?: (
    component: EnabledComponent,
    commandId: string,
  ) => Promise<ComponentInsert | null>
}

const host = createStore<ComponentEditorHost | null>(null)

/** The host editors use now; changes when the runtime provides or withdraws it. */
export const componentEditorHost: Readable<ComponentEditorHost | null> = host

/** Provides the host; the returned function withdraws it again (only if it is still this one). */
export const provideComponentEditorHost = (next: ComponentEditorHost): (() => void) => {
  host.set(next)
  return () => {
    if (host.get() === next) host.set(null)
  }
}

/**
 * The host without a runtime: every block "loads" at once and shows a placeholder naming its
 * component, so the reader knows what the fence is for and its source stays one click away.
 */
export const placeholderHost = (label: (componentName: string) => string): ComponentBlockHost => ({
  webStatus: () => "ready",
  loadWeb: () => undefined,
  onWebChange: () => () => undefined,
  mount: (element, block) => {
    const name = blockComponent(knownComponents(), block.language)?.name ?? block.language
    element.dataset["componentPlaceholder"] = ""
    element.textContent = label(name)
  },
  unmount: (element) => {
    element.textContent = ""
  },
})

/**
 * The host the editor's `ComponentBlocks` extension talks to: whichever is provided when it asks,
 * else `fallback`. Module loads of a host provided later are followed, and so is the change of host.
 */
export const currentBlockHost = (fallback: ComponentBlockHost): ComponentBlockHost => {
  const active = () => host.get() ?? fallback
  /** Which host drew each element, so it is the one that removes it. */
  const drawnBy = new WeakMap<HTMLElement, ComponentBlockHost>()
  return {
    webStatus: (component) => active().webStatus(component),
    loadWeb: (component) => active().loadWeb(component),
    onWebChange: (listener) => {
      let stop = active().onWebChange(listener)
      const stopHost = host.subscribe(() => {
        stop()
        stop = active().onWebChange(listener)
        listener()
      })
      return () => {
        stop()
        stopHost()
      }
    },
    mount: (element, block) => {
      const drawing = active()
      const previous = drawnBy.get(element)
      if (previous !== undefined && previous !== drawing) previous.unmount(element)
      drawnBy.set(element, drawing)
      drawing.mount(element, block)
    },
    unmount: (element) => {
      drawnBy.get(element)?.unmount(element)
      drawnBy.delete(element)
    },
  }
}

/** One command a component brings to the `/` menu. */
export interface ComponentCommand {
  readonly key: string
  readonly title: string
  readonly keywords: ReadonlyArray<string>
  /** What to insert; `null` when nothing goes in. */
  readonly run: () => Promise<ComponentInsert | null>
}

/**
 * The `/` commands of the enabled components in `locale`: one per block type they draw (an empty
 * fence of that block), then their own slash commands when the host can run them.
 */
export const componentCommands = (
  components: ReadonlyArray<EnabledComponent>,
  locale: string,
): ReadonlyArray<ComponentCommand> => {
  const runner = host.get()?.runSlashCommand
  return components.flatMap((component) => [
    ...(component.contributes.docBlocks ?? []).map((block): ComponentCommand => ({
      key: `component-block:${component.id}.${block.type}`,
      title: localized(block.title, locale),
      keywords: [component.name.toLowerCase(), block.type.toLowerCase()],
      run: async () => ({ kind: "block", language: `${component.id}.${block.type}`, source: "" }),
    })),
    ...(runner === undefined
      ? []
      : (component.contributes.slashCommands ?? []).map((command): ComponentCommand => ({
          key: `component-command:${component.id}.${command.id}`,
          title: localized(command.title, locale),
          keywords: [component.name.toLowerCase(), ...(command.keywords ?? [])],
          run: () => runner(component, command.id),
        }))),
  ])
}
