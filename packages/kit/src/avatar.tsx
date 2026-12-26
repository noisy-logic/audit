import { Image } from "@kobalte/core/image"
import { For, Show } from "solid-js"
import { cx } from "./recipes.ts"
import { useStrings } from "./strings.tsx"

export type AvatarSize = "xs" | "sm" | "base" | "lg"

const sizes: Record<AvatarSize, string> = {
  xs: "size-5 text-xs",
  sm: "size-6 text-xs",
  base: "size-8 text-sm",
  lg: "size-10 text-base",
}

/** Up to two initials of a name. */
const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase() ?? "")
    .join("")

export type AvatarProps = {
  name: string
  src?: string
  size?: AvatarSize
  class?: string
  /** Inside a group: a ring in the surface colour separates overlapping avatars. */
  grouped?: boolean
}

/** A person's picture, or their initials on `tint` until it loads or when there is none. */
export const Avatar = (props: AvatarProps) => (
  <Image
    class={cx(
      "inline-flex shrink-0 select-none items-center justify-center overflow-hidden rounded-full bg-tint font-medium text-fg",
      props.grouped ? "ring-2 ring-surface" : "ring-1 ring-inset ring-line",
      sizes[props.size ?? "base"],
      props.class,
    )}
  >
    <Show when={props.src}>
      <Image.Img src={props.src} alt={props.name} class="size-full object-cover" />
    </Show>
    <Image.Fallback>
      <span role="img" aria-label={props.name}>
        {initials(props.name)}
      </span>
    </Image.Fallback>
  </Image>
)

export type AvatarGroupProps = {
  people: ReadonlyArray<{ name: string; src?: string }>
  /** How many to draw before "+N". */
  max?: number
  size?: AvatarSize
}

/** Overlapping avatars with a "+N" count for the rest. */
export const AvatarGroup = (props: AvatarGroupProps) => {
  const strings = useStrings()
  const max = () => props.max ?? 4
  const rest = () => props.people.length - max()
  return (
    <div class="flex items-center -space-x-1">
      <For each={props.people.slice(0, max())}>
        {(person) => <Avatar name={person.name} src={person.src} size={props.size} grouped />}
      </For>
      <Show when={rest() > 0}>
        <span
          class={cx(
            "inline-flex shrink-0 items-center justify-center rounded-full bg-tint font-medium text-fg-subtle ring-2 ring-surface tabular-nums",
            sizes[props.size ?? "base"],
          )}
          role="img"
          aria-label={strings.more(rest())}
        >
          +{rest()}
        </span>
      </Show>
    </div>
  )
}
