/**
 * Where the editor and the read-only text meet installed components, without naming any and
 * without the editor: the component runtime, which loads only in a workspace that has components,
 * provides the one block host (`ComponentBlockHost`), and every editor (`component-blocks.ts`) and
 * reader draws component blocks through it. Until it does, and for a component turned off, a block
 * shows its fence's source. A component's own slash commands reach the editor as feature slash
 * commands (`featureSlashItems`).
 */
import type { EnabledComponent } from "@audit/domain/components/schema"
import { createStore, type Readable } from "../store.ts"

/** What a mounted block shows. */
export interface DocBlockMount {
  readonly language: string
  readonly source: string
  readonly editable: boolean
  /** Replaces the fence's text; does nothing while the text is read-only. */
  readonly onChange: (source: string) => void
}

/** Where a component's web module is: still loading, ready to render, or failed. */
export type WebStatus = "loading" | "ready" | "failed"

/** What the component runtime provides: its module loader and its renderer. */
export interface ComponentBlockHost {
  /** The state already known for a component's module, without starting a load. */
  readonly webStatus: (component: EnabledComponent) => WebStatus
  /** Starts loading a component's module (once; a failed load is retried). */
  readonly loadWeb: (component: EnabledComponent) => void
  /** Called whenever a module finishes loading or fails; returns the unsubscribe. */
  readonly onWebChange: (listener: () => void) => () => void
  /** Renders the block into `element`, or updates the one already there, keeping its state. */
  readonly mount: (element: HTMLElement, block: DocBlockMount) => void
  readonly unmount: (element: HTMLElement) => void
}

/** The component and block type a fence language names, or `null` for an ordinary language. */
export const parseBlockLanguage = (
  language: string,
): { readonly componentId: string; readonly type: string } | null => {
  const match = /^([a-z][a-z0-9-]{0,39})\.([A-Za-z0-9_-]{1,64})$/.exec(language)
  return match === null ? null : { componentId: match[1] ?? "", type: match[2] ?? "" }
}

/** The enabled component that renders blocks of `language`, if any. */
export const blockComponent = (
  components: ReadonlyArray<EnabledComponent>,
  language: string,
): EnabledComponent | null => {
  const parsed = parseBlockLanguage(language)
  if (parsed === null) return null
  const component = components.find((candidate) => candidate.id === parsed.componentId)
  const declared = component?.contributes.docBlocks?.some((block) => block.type === parsed.type)
  return component !== undefined && declared === true ? component : null
}

const host = createStore<ComponentBlockHost | null>(null)

/** The host provided now; changes when the runtime provides or withdraws it. */
export const componentBlockHost: Readable<ComponentBlockHost | null> = host

/** Provides the host; the returned function withdraws it again (only if it is still this one). */
export const provideComponentBlockHost = (next: ComponentBlockHost): (() => void) => {
  host.set(next)
  return () => {
    if (host.get() === next) host.set(null)
  }
}

/**
 * The host one place talks to: whichever is provided when it asks; with none, a module that never
 * loads, so the source shows. `within` runs each mount and update where the place lives, so a block
 * drawn as a Solid component reads the app's contexts. Module loads of a host provided later are
 * followed, and so is the change of host.
 */
export const currentBlockHost = (
  within: (run: () => void) => void = (run) => run(),
): ComponentBlockHost => {
  /** Which host drew each element, so it is the one that removes it. */
  const drawnBy = new WeakMap<HTMLElement, ComponentBlockHost>()
  return {
    webStatus: (component) => host.get()?.webStatus(component) ?? "loading",
    loadWeb: (component) => host.get()?.loadWeb(component),
    onWebChange: (listener) => {
      let stop = host.get()?.onWebChange(listener) ?? (() => undefined)
      const stopHost = host.subscribe(() => {
        stop()
        stop = host.get()?.onWebChange(listener) ?? (() => undefined)
        listener()
      })
      return () => {
        stop()
        stopHost()
      }
    },
    mount: (element, block) => {
      const drawing = host.get()
      const previous = drawnBy.get(element)
      if (previous !== undefined && previous !== drawing) previous.unmount(element)
      if (drawing === null) {
        drawnBy.delete(element)
        return
      }
      drawnBy.set(element, drawing)
      within(() => drawing.mount(element, block))
    },
    unmount: (element) => {
      drawnBy.get(element)?.unmount(element)
      drawnBy.delete(element)
    },
  }
}
