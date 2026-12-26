import { Breadcrumbs as Base } from "@kobalte/core/breadcrumbs"
import ChevronsUpDown from "lucide-solid/icons/chevrons-up-down"
import Star from "lucide-solid/icons/star"
import { createMemo, createSignal, For, Show, type JSX } from "solid-js"
import type { Icon } from "./button.tsx"
import { SearchField } from "./field.tsx"
import { Popover } from "./popover.tsx"
import { cx, iconButton, item, page } from "./recipes.ts"
import { useStrings } from "./strings.tsx"

export type PageHeaderProps = {
  title: JSX.Element
  /** 24 px glyph before the title. */
  icon?: Icon
  description?: JSX.Element
  /** Buttons at the top right: secondary first, primary last, 40 px. */
  actions?: JSX.Element
  /** A badge after the title (status, version). */
  badge?: JSX.Element
  class?: string
}

/** The head of a directory page: 30 px semibold title, 16 px muted description, no rule under it. */
export const PageHeader = (props: PageHeaderProps) => (
  <header class={cx("flex items-start justify-between gap-4", props.class)}>
    <div class="min-w-0">
      <div class="flex min-w-0 items-center gap-1.5">
        <Show when={props.icon}>
          {(icon) => {
            const Glyph = icon()
            return <Glyph size={24} aria-hidden="true" class="shrink-0 text-fg-subtle" />
          }}
        </Show>
        {/* The page heading: focus lands on it after a navigation (`data-route-focus`). */}
        <h1
          class={cx(page.title, "min-w-0 break-words outline-none")}
          tabIndex={-1}
          data-route-focus=""
        >
          {props.title}
        </h1>
        <Show when={props.badge}>
          <span class="ms-1.5 shrink-0 self-center">{props.badge}</span>
        </Show>
      </div>
      <Show when={props.description}>
        <p class={cx(page.description, "mt-1.5")}>{props.description}</p>
      </Show>
    </div>
    <Show when={props.actions}>
      <div class="flex shrink-0 flex-wrap items-center gap-2">{props.actions}</div>
    </Show>
  </header>
)

export type Sibling = { id: string; label: string; href: string }

export type BreadcrumbsProps = {
  /** The type: links back to its list. */
  type: { label: string; href: string; icon?: Icon }
  /** The object, strong; omit on lists. */
  object?: string
  /** The object's own page, when `page` follows it. */
  objectHref?: string
  /** A view of the object ("Board"), after it; it is then the current page. */
  page?: string
  /** Other objects of the type, offered by the ⌃⌄ switcher. */
  siblings?: ReadonlyArray<Sibling>
  /** Names the switcher (defaults to "Switch <type>"). */
  switchLabel?: string
  starred?: boolean
  onStarredChange?: (starred: boolean) => void
  starLabel?: string
  /** Names the trail where a page shows more than one (defaults to "Breadcrumbs"). */
  label?: string
}

/** "Type / Object ⌃⌄ ☆" for the top bar. */
export const Breadcrumbs = (props: BreadcrumbsProps) => {
  const strings = useStrings()
  return (
    <Base
      separator="/"
      aria-label={props.label ?? strings.breadcrumbs}
      class="flex min-w-0 items-center"
    >
      <ol class="flex min-w-0 items-center gap-1.5 text-base">
        <li class="flex shrink-0 items-center">
          <Base.Link
            href={props.type.href}
            current={props.object === undefined}
            class="inline-flex items-center gap-1.5 rounded-md px-1 py-0.5 text-fg-subtle hover:text-fg data-current:text-fg-strong data-current:font-medium pointer-coarse:min-h-11 pointer-coarse:min-w-11 justify-center"
          >
            {props.type.icon && <props.type.icon size={16} aria-hidden="true" />}
            {/* On phones an object page shows the type by its icon only, leaving room for the object. */}
            <span class={props.object && props.type.icon ? "max-sm:sr-only" : undefined}>
              {props.type.label}
            </span>
          </Base.Link>
        </li>
        <Show when={props.object}>
          <li class="flex shrink-0 items-center text-fg-placeholder" aria-hidden="true">
            <Base.Separator />
          </li>
          <li class="flex min-w-0 items-center gap-0.5">
            <Base.Link
              current={props.page === undefined}
              href={props.page === undefined ? undefined : props.objectHref}
              class="truncate rounded-md px-1 font-medium text-fg-strong"
              title={props.object}
            >
              {props.object}
            </Base.Link>
            <Show when={props.siblings}>
              {(siblings) => (
                <Switcher
                  label={props.switchLabel ?? strings.switchTo(props.type.label)}
                  siblings={siblings()}
                  current={props.object ?? ""}
                />
              )}
            </Show>
            <Show when={props.onStarredChange}>
              <button
                type="button"
                class={iconButton("ghost", "sm")}
                aria-label={props.starLabel ?? "Star"}
                aria-pressed={props.starred === true}
                onClick={() => props.onStarredChange?.(!props.starred)}
              >
                <Star
                  size={14}
                  aria-hidden="true"
                  class={props.starred ? "fill-current text-fg-strong" : "text-fg-subtle"}
                />
              </button>
            </Show>
          </li>
          <Show when={props.page}>
            <li
              class="flex shrink-0 items-center text-fg-placeholder max-sm:hidden"
              aria-hidden="true"
            >
              <Base.Separator />
            </li>
            <li class="flex shrink-0 items-center max-sm:hidden">
              <Base.Link current class="px-1 text-fg-strong">
                {props.page}
              </Base.Link>
            </li>
          </Show>
        </Show>
      </ol>
    </Base>
  )
}

const Switcher = (props: { label: string; siblings: ReadonlyArray<Sibling>; current: string }) => {
  const strings = useStrings()
  const [query, setQuery] = createSignal("")
  const shown = createMemo(() =>
    props.siblings.filter((sibling) => sibling.label.toLowerCase().includes(query().toLowerCase())),
  )
  return (
    <Popover
      placement="bottom-start"
      label={props.label}
      class="w-switcher p-1.5"
      trigger={(trigger) => (
        <button
          {...trigger}
          type="button"
          class={iconButton("ghost", "sm")}
          aria-label={props.label}
        >
          <ChevronsUpDown size={14} aria-hidden="true" class="text-fg-subtle" />
        </button>
      )}
    >
      <SearchField
        size="sm"
        value={query()}
        onValueChange={setQuery}
        aria-label={strings.search}
        placeholder={strings.search}
      />
      <ul class="mt-1.5 flex max-h-72 flex-col overflow-y-auto">
        <For
          each={shown()}
          fallback={<li class="px-2 py-1.5 text-base text-fg-subtle">{strings.noResults}</li>}
        >
          {(sibling) => (
            <li>
              <a
                href={sibling.href}
                class={cx(item, "hover:bg-tint")}
                aria-current={sibling.label === props.current ? "page" : undefined}
              >
                <span class="truncate">{sibling.label}</span>
              </a>
            </li>
          )}
        </For>
      </ul>
    </Popover>
  )
}
