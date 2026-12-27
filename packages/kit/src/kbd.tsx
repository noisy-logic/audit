import { For } from "solid-js"
import { kbd } from "./recipes.ts"

/** A key or a key sequence ("⌘", "K"). */
export const Kbd = (props: { keys: ReadonlyArray<string>; label?: string }) => (
  <kbd class="inline-flex items-center gap-0.5 font-sans" aria-label={props.label}>
    <For each={props.keys}>{(key) => <kbd class={kbd}>{key}</kbd>}</For>
  </kbd>
)
