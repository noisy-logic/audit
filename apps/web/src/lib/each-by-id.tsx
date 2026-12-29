import { type Accessor, createMemo, For, type JSX } from "solid-js"

/**
 * A list whose rows are known by their id. `For` knows them by the object: read again, a list
 * brings new objects, and every row was drawn anew, with the focus, the text being typed and the
 * open menu in it gone. Here a row keeps its element while its data changes.
 */
export const EachById = <T extends { readonly id: string }>(props: {
  readonly each: ReadonlyArray<T> | undefined
  readonly fallback?: JSX.Element
  readonly children: (item: Accessor<T>, index: Accessor<number>) => JSX.Element
}) => {
  const ids = createMemo(() => (props.each ?? []).map((item) => item.id))
  const byId = createMemo(() => new Map((props.each ?? []).map((item) => [item.id, item])))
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
