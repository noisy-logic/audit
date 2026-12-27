/**
 * A fence of an installed component's block in read-only text, drawn by the component through the
 * host its runtime provides (`web-core/editor/component-host`). While the component is missing,
 * turned off, loading or failed, the fence's source shows instead, so the text stays readable.
 */
import {
  blockComponent,
  componentBlockHost,
  currentBlockHost,
} from "@audit/web-core/editor/component-host"
import { knownComponents, onKnownComponentsChange } from "@audit/web-core/extensions/known"
import {
  createEffect,
  createSignal,
  getOwner,
  onCleanup,
  runWithOwner,
  Show,
  type JSX,
} from "solid-js"
import { fromStore } from "../lib/reactive.ts"

/** `fallback` (the source) unless an enabled, loaded component draws blocks of `language`. */
export const ComponentBlockView = (props: {
  readonly language: string
  readonly source: string
  readonly fallback: JSX.Element
}) => {
  const owner = getOwner()
  const components = fromStore({ get: knownComponents, subscribe: onKnownComponentsChange })
  const provided = fromStore(componentBlockHost)
  const host = currentBlockHost((run) => runWithOwner(owner, run))
  // Bumped when a module loads or fails, which the component list does not show.
  const [modules, setModules] = createSignal(0)
  onCleanup(host.onWebChange(() => setModules((count) => count + 1)))
  const ready = () => {
    void modules()
    if (provided() === null) return false
    const component = blockComponent(components(), props.language)
    if (component === null) return false
    const status = host.webStatus(component)
    if (status === "loading") host.loadWeb(component)
    return status === "ready"
  }
  return (
    <Show when={ready()} fallback={props.fallback}>
      <div
        class="component-block"
        ref={(element) => {
          // A mounted block gets a changed source in place (a live doc read by someone else).
          createEffect(() =>
            host.mount(element, {
              language: props.language,
              source: props.source,
              editable: false,
              onChange: () => undefined,
            }),
          )
          onCleanup(() => host.unmount(element))
        }}
      />
    </Show>
  )
}
