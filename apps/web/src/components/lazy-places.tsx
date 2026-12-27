/**
 * Component places for core screens, loaded only while some component is enabled: a screen that
 * shows them costs nothing in a workspace without components (`places.tsx` and the runtime come in
 * their own chunk, the first time a place is drawn).
 */
import { lazy, Show, type ComponentProps } from "solid-js"
import { fromStore } from "../lib/reactive.ts"
import { enabledComponents } from "./watch.ts"

const Sections = lazy(() =>
  import("./places.tsx").then((places) => ({ default: places.ComponentSections })),
)

/** The sections installed components add beside a task or a doc. */
export const ComponentSections = (props: ComponentProps<typeof Sections>) => {
  const components = fromStore(enabledComponents)
  return (
    <Show when={(components()?.length ?? 0) > 0}>
      <Sections {...props} />
    </Show>
  )
}
