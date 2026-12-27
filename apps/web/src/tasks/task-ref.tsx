import { displayTaskRef, shortTaskRef } from "@audit/domain/projects/refs"
import { Show } from "solid-js"

/**
 * A project's address isolated in running text (first-strong isolate … pop): one written right to
 * left keeps its own order and what follows it (`#12`, a full stop) stays after it. For text that
 * must stay one translated sentence; elsewhere `TaskRef` does the same.
 */
export const isolated = (slug: string) => `\u2068${slug}\u2069`

/**
 * Every task reference shown on screen: `#34` inside its own project (`within`), `engineering#34`
 * elsewhere, `#34` when the project is not known. The whole reference reads left to right as the
 * domain writes it, and the project's address inside it is isolated, so an address written right
 * to left keeps its order and the number stays after it instead of being pulled into it.
 */
export const TaskRef = (props: {
  readonly slug: string | null
  readonly number: number
  readonly within?: string | null
  readonly class?: string
}) => {
  const short = () => shortTaskRef(props.number)
  const slug = () =>
    props.slug !== null && displayTaskRef(props.slug, props.number, props.within) !== short()
      ? props.slug
      : undefined
  return (
    <span dir="ltr" class={props.class}>
      <Show when={slug()}>{(shown) => <bdi>{shown()}</bdi>}</Show>
      {short()}
    </span>
  )
}
