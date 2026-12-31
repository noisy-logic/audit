import { Image } from "@kobalte/core/image"
import { For, Show } from "solid-js"
import { cx } from "./recipes.ts"
import { useStrings } from "./strings.tsx"

export type AvatarSize = "xs" | "sm" | "base" | "lg"

// 20, 24, 32 and 40 px.
const sizes: Record<AvatarSize, string> = {
  xs: "size-5 text-xs",
  sm: "size-6 text-xs",
  base: "size-8 text-sm",
  lg: "size-10 text-base",
}

// The "+N" count: as tall as an avatar and as wide as its digits ("+27" needs more than 20 px).
const pills: Record<AvatarSize, string> = {
  xs: "h-5 min-w-5 px-1 text-xs",
  sm: "h-6 min-w-6 px-1 text-xs",
  base: "h-8 min-w-8 px-1.5 text-sm",
  lg: "h-10 min-w-10 px-2 text-base",
}

// Overlap in a group: at most what the ring and the letters' inset leave free, so no letter hides.
const overlaps: Record<AvatarSize, string> = {
  xs: "-space-x-0.5",
  sm: "-space-x-0.5",
  base: "-space-x-1",
  lg: "-space-x-1",
}

const tints = [
  "bg-avatar-1",
  "bg-avatar-2",
  "bg-avatar-3",
  "bg-avatar-4",
  "bg-avatar-5",
  "bg-avatar-6",
]

/** The same tint for the same name, every time and everywhere. */
const tintOf = (name: string) => {
  let hash = 0
  for (const char of name) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0
  return tints[hash % tints.length]
}

/**
 * The name's first letter, at every size: one rule, so a person reads the same in the top bar, a
 * list and on a card, and the letter fits the 20 px circle as well as the 40 px one.
 */
const initial = (name: string) => [...name.trim()][0]?.toUpperCase() ?? ""

export type AvatarProps = {
  name: string
  src?: string
  size?: AvatarSize
  class?: string
  /** Inside a group: a ring in the surface colour separates overlapping avatars. */
  grouped?: boolean
  /** Beside the person's visible name: hidden from screen readers, so the name is read once. */
  decorative?: boolean
}

/** A person's picture, or their initials on a tint of their own until it loads or when there is none. */
export const Avatar = (props: AvatarProps) => {
  const size = () => props.size ?? "base"
  return (
    <Image
      class={cx(
        "relative inline-flex shrink-0 select-none items-center justify-center overflow-hidden rounded-full font-medium text-fg",
        tintOf(props.name),
        props.grouped ? "ring-2 ring-surface" : "ring-1 ring-inset ring-line",
        sizes[size()],
        props.class,
      )}
    >
      <Show when={props.src}>
        <Image.Img
          src={props.src}
          alt={props.decorative ? "" : props.name}
          class="size-full object-cover"
        />
      </Show>
      <Image.Fallback class="flex size-full items-center justify-center leading-none">
        <span
          role={props.decorative ? undefined : "img"}
          aria-label={props.decorative ? undefined : props.name}
          aria-hidden={props.decorative || undefined}
        >
          {initial(props.name)}
        </span>
      </Image.Fallback>
    </Image>
  )
}

export type AvatarGroupProps = {
  people: ReadonlyArray<{ name: string; src?: string }>
  /** How many to draw before "+N". */
  max?: number
  size?: AvatarSize
  /** Beside the people's visible names: hidden from screen readers. */
  decorative?: boolean
}

/** Overlapping avatars, the first on top, with a "+N" count for the rest. */
export const AvatarGroup = (props: AvatarGroupProps) => {
  const strings = useStrings()
  const max = () => props.max ?? 4
  const size = () => props.size ?? "base"
  const rest = () => props.people.length - max()
  return (
    <div class={cx("isolate flex items-center", overlaps[size()])}>
      <For each={props.people.slice(0, max())}>
        {(person, index) => (
          <Avatar
            name={person.name}
            src={person.src}
            size={size()}
            grouped
            decorative={props.decorative}
            class={zIndex[Math.min(index(), zIndex.length - 1)]}
          />
        )}
      </For>
      <Show when={rest() > 0}>
        <span
          class={cx(
            "relative inline-flex shrink-0 items-center justify-center rounded-full bg-tint leading-none font-medium text-fg-subtle ring-2 ring-surface tabular-nums",
            pills[size()],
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

// Earlier avatars sit on top, so each one covers only the ring side of the next.
const zIndex = ["z-6", "z-5", "z-4", "z-3", "z-2", "z-1"]
