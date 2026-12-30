import { type Accessor, createMemo, For, type JSX } from "solid-js"

type EachByIdProps<T> = {
  readonly each: ReadonlyArray<T> | undefined
  readonly fallback?: JSX.Element
  readonly children: (item: Accessor<T>, index: Accessor<number>) => JSX.Element
} & ([T] extends [{ readonly id: string }]
  ? { readonly id?: (item: T) => string }
  : {
      /** What tells the rows apart: their `id` field by default. */
      readonly id: (item: T) => string
    })

const ownId = (item: { readonly id: string }) => item.id

/**
 * A list whose rows are known by their id. `For` knows them by the object: read again, a list
 * brings new objects, and every row was drawn anew, with the focus, the text being typed and the
 * open menu in it gone. Here a row keeps its element while its data changes.
 */
export const EachById = <T,>(props: EachByIdProps<T>) => {
  // Without `id`, the props' type admits only items with an `id` field, which `T` cannot say here.
  const byField = ownId as (item: T) => string
  const idOf = (item: T) => (props.id ?? byField)(item)
  const ids = createMemo(() => (props.each ?? []).map(idOf))
  const byId = createMemo(() => new Map((props.each ?? []).map((item) => [idOf(item), item])))
  return (
    <For each={ids()} fallback={props.fallback}>
      {/* A row that is leaving is read once more before it goes. */}
      {(id, index) =>
        props.children(
          createMemo<T>((last) => byId().get(id) ?? last!),
          index,
        )
      }
    </For>
  )
}
