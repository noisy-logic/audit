/**
 * Component places for core screens, loaded only while some component is enabled: a screen that
 * shows them costs nothing in a workspace without components (`places.tsx` and the runtime come in
 * their own chunk, the first time a place is drawn).
 */
import { parseExternalKey } from "@audit/domain/components/links"
import type { EnabledComponent } from "@audit/domain/components/schema"
import { Show, Suspense, type ComponentProps } from "solid-js"
import { lazy } from "../lib/lazy.ts"
import { fromStore } from "../lib/reactive.ts"
import { enabledComponents } from "./watch.ts"

const Sections = lazy(() =>
  import("./places.tsx").then((places) => ({ default: places.ComponentSections })),
)

const LinkCard = lazy(() =>
  import("./places.tsx").then((places) => ({ default: places.ComponentLinkCard })),
)

/**
 * An address a component recognises, drawn by it; its code loads with the first one. Its own
 * boundary waits for that code: the one above holds the whole conversation or document.
 */
export const ComponentLinkCard = (props: ComponentProps<typeof LinkCard>) => (
  <Suspense>
    <LinkCard {...props} />
  </Suspense>
)

/**
 * The component that draws the card of a stored link key itself (its manifest's link has
 * `card`), and that link's id; `null` when none does and the app draws visible cards.
 */
export const linkCardOwner = (
  components: ReadonlyArray<EnabledComponent> | undefined,
  key: string,
): { readonly componentId: string; readonly link: string } | null => {
  const parts = parseExternalKey(key)
  if (parts === null) return null
  const component = components?.find((candidate) => candidate.id === parts.componentId)
  const declared = component?.contributes.links?.some(
    (link) => link.id === parts.linkId && link.card === true,
  )
  return declared === true ? { componentId: parts.componentId, link: parts.linkId } : null
}

/** The sections installed components add beside a task or a doc. */
export const ComponentSections = (props: ComponentProps<typeof Sections>) => {
  const components = fromStore(enabledComponents)
  return (
    <Show when={(components()?.length ?? 0) > 0}>
      {/* Its own boundary waits for the code: the one above holds the whole task or doc. */}
      <Suspense>
        <Sections {...props} />
      </Suspense>
    </Show>
  )
}
