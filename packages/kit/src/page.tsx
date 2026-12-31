import { Breadcrumbs as Base } from "@kobalte/core/breadcrumbs"
import Check from "lucide-solid/icons/check"
import ChevronsUpDown from "lucide-solid/icons/chevrons-up-down"
import Star from "lucide-solid/icons/star"
import {
  children,
  createEffect,
  createMemo,
  createSignal,
  For,
  on,
  onCleanup,
  onMount,
  Show,
  type JSX,
} from "solid-js"
import type { Icon } from "./button.tsx"
import { SearchField } from "./field.tsx"
import { Popover } from "./popover.tsx"
import { cx, iconButton, item, page } from "./recipes.ts"
import { useStrings } from "./strings.tsx"

export type PageHeaderProps = {
  title: JSX.Element
  /** 24 px glyph before the title (20 px when compact). */
  icon?: Icon
  /** How many the page lists ("12"), muted beside the title; a short `subtitle` takes its place. */
  count?: JSX.Element
  /** One short line beside the title, where a list page has its count. */
  subtitle?: JSX.Element
  /** A longer explanation under the row; directory and settings pages only, never compact. */
  description?: JSX.Element
  /** At the end of the row: secondary first, primary last, 36 px like every control in it. */
  actions?: JSX.Element
  /** A badge after the title (status, version). */
  badge?: JSX.Element
  /**
   * `compact`: one 36 px row with an 18 px title for a page whose content needs the height (a
   * board), `toolbar` between the title and the actions. Short of room (a panel beside it,
   * narrower than `--container-header`), the title truncates and the count is read, not shown,
   * before the row wraps; children style themselves for it with `@max-header:`.
   */
  size?: "base" | "compact"
  /** Compact only: the page's own controls (search, filters), given the room the row has left. */
  toolbar?: JSX.Element
  /**
   * `false`: below 768 px the app's top bar names the page already, so the title row is read but
   * not shown (the heading still takes focus after a navigation).
   */
  phoneTitle?: boolean
  class?: string
}

/**
 * The head of every page: title, its count or a short subtitle, and the actions in one row; 36 px
 * controls in it, pills keep their own height and sit on the row's centre. No rule under it.
 */
export const PageHeader = (props: PageHeaderProps) => {
  const compact = () => props.size === "compact"
  // Resolved once: read twice (whether to show, then what), a slot would be built twice, and a
  // popover in the throwaway copy would open with the shown one, anchored to nothing.
  const toolbar = children(() => props.toolbar)
  const actions = children(() => props.actions)
  let heading: HTMLHeadingElement | undefined
  // Compact, the title gives way to the toolbar down to about 12 characters, or its whole width
  // when shorter (a fixed minimum would leave a gap after a short name), and no further. Measured
  // whenever the heading's box changes: a page drawn before it is shown (a pending route) measures
  // 0 at first, and the fonts or the title may change after.
  const [titleKeeps, setTitleKeeps] = createSignal(0)
  // A cut title is whole in its tooltip.
  const [cutTitle, setCutTitle] = createSignal<string>()
  const keepTitle = () => {
    if (heading === undefined || !compact() || heading.scrollWidth === 0) return
    const em = Number.parseFloat(getComputedStyle(heading).fontSize)
    setTitleKeeps(Math.min(TITLE_KEEPS_EM * em, heading.scrollWidth))
    if (heading.scrollWidth <= heading.clientWidth) {
      setCutTitle(undefined)
      return
    }
    // What the eye reads, without the words there for screen readers only ("UiWorstCase list").
    const shown = heading.cloneNode(true) as HTMLElement
    for (const hidden of shown.querySelectorAll(".sr-only")) hidden.remove()
    setCutTitle(shown.textContent)
  }
  createEffect(
    on(
      () => props.title,
      () => requestAnimationFrame(keepTitle),
    ),
  )
  onMount(() => {
    if (heading === undefined || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(keepTitle)
    observer.observe(heading)
    onCleanup(() => observer.disconnect())
  })
  return (
    <header class={cx("flex min-w-0 flex-col gap-1.5", compact() && "@container", props.class)}>
      <div
        class={cx(
          "flex min-h-9 min-w-0 items-center",
          // A title kept for the phone's top bar leaves no empty row behind when nothing else is in it.
          props.phoneTitle === false && "max-md:min-h-0",
          // One row when compact: the toolbar wraps inside itself, once the title has given way.
          // Where the header itself is narrow (a phone, a tablet with the sidebar open), the
          // toolbar takes a row of its own under the title and the actions.
          compact() ? "gap-3 @max-[37.5rem]:flex-wrap" : "flex-wrap gap-x-4 gap-y-3",
        )}
      >
        <div
          class={cx(
            "items-baseline",
            // Short of room, the title truncates, down to 112 px of its own (the count beside it
            // stays whole), before the toolbar gives up anything. A grid, because only a track
            // counts with that minimum: a flex box would count with the title's whole width.
            compact()
              ? "grid min-w-min shrink-99 auto-cols-max grid-flow-col gap-2"
              : "flex min-w-0 gap-2.5",
            props.phoneTitle === false && "max-md:sr-only max-md:min-w-0",
          )}
          style={{
            "grid-template-columns": compact()
              ? `${props.icon === undefined ? "" : "max-content "}minmax(${titleKeeps()}px, max-content)`
              : undefined,
          }}
        >
          <Show when={props.icon}>
            {(icon) => {
              const Glyph = icon()
              return (
                <Glyph
                  size={compact() ? 20 : 24}
                  aria-hidden="true"
                  class="shrink-0 self-center text-fg-subtle"
                />
              )
            }}
          </Show>
          {/* The page heading: focus lands on it after a navigation (`data-route-focus`). */}
          <h1
            ref={(element) => (heading = element)}
            class={cx(
              compact() ? page.compactTitle : page.title,
              "min-w-0 break-words outline-none",
              // As wide as its text, never wider than its track: a shorter title then measures
              // less after a longer one (switching from a long project name to "QA").
              compact() && "max-w-full justify-self-start truncate",
            )}
            tabIndex={-1}
            data-route-focus=""
            dir="auto"
            title={cutTitle()}
          >
            {props.title}
          </h1>
          <Show when={props.badge}>
            <span class="shrink-0 self-center">{props.badge}</span>
          </Show>
          <Show when={props.count ?? props.subtitle}>
            <span
              class={cx(
                // The count gives way to the toolbar beside the title; on a row of its own again.
                compact() ? "text-base @min-[37.5rem]:@max-header:sr-only" : "text-lg",
                "min-w-0 truncate text-fg-subtle",
                props.count !== undefined && "shrink-0 tabular-nums",
              )}
            >
              {props.count ?? props.subtitle}
            </span>
          </Show>
        </div>
        <Show when={compact() && toolbar()}>
          <div class="flex min-w-0 flex-auto items-center @max-[37.5rem]:order-last @max-[37.5rem]:basis-full">
            {toolbar()}
          </div>
        </Show>
        <Show when={actions()}>
          <div class="ms-auto flex shrink-0 flex-wrap items-center gap-2">{actions()}</div>
        </Show>
      </div>
      <Show when={!compact() && props.description}>
        <p class={page.description}>{props.description}</p>
      </Show>
    </header>
  )
}

/** Ems of a compact title kept in view however little room the row has: about 12 characters. */
const TITLE_KEEPS_EM = 7.5

/**
 * `keywords`: text the switcher's search finds it by without showing it, such as a project's slug
 * (`engineering`); a search written as `engineering#34` or `engineering/Onboarding` finds the
 * sibling whose keywords start with what comes before `#` or `/`.
 */
export type Sibling = { id: string; label: string; keywords?: string; href: string }

/** A name in its own direction: a right-to-left name is cut at its own end. */
const Name = (props: { name: string }) => (
  <span dir="auto" class="min-w-0 truncate">
    {props.name}
  </span>
)

export type BreadcrumbsProps = {
  /** The type: links back to its list. */
  type: { label: string; href: string; icon?: Icon }
  /** The object, strong; omit on lists. */
  object?: string
  /** The object's own page, when `page` follows it. */
  objectHref?: string
  /** A view of the object ("Board"), after it; it is then the current page. */
  page?: JSX.Element
  /** The view's own page, when `after` goes deeper (a doc in a project's docs). */
  pageHref?: string
  /**
   * Steps after the view (a doc's folders), as `<li>` items; the last is the current page. Without
   * a `page`, they follow the object (a board's own name and its switch), which links to its page.
   */
  after?: JSX.Element
  /** Other objects of the type, offered by the ⌃⌄ switcher. */
  siblings?: ReadonlyArray<Sibling>
  /**
   * Where the switcher's search leads beyond the siblings: a row offered first for what was typed
   * (a task named `engineering#34`), or `undefined`.
   */
  jumpTo?: (query: string) => Sibling | undefined
  /** Names the switcher (defaults to "Switch <type>"). */
  switchLabel?: string
  starred?: boolean
  onStarredChange?: (starred: boolean) => void
  starLabel?: string
  /** Names the trail where a page shows more than one (defaults to "Breadcrumbs"). */
  label?: string
}

/**
 * One step of the trail: a link, or the page open now, marked `aria-current="page"` rather than
 * drawn as a link that does nothing.
 */
const Crumb = (props: {
  current: boolean
  href: string | undefined
  class: string
  title?: string
  children: JSX.Element
}) => (
  <Show
    when={!props.current && props.href}
    fallback={
      <span
        aria-current={props.current ? "page" : undefined}
        data-current={props.current ? "" : undefined}
        class={props.class}
        title={props.title}
      >
        {props.children}
      </span>
    }
  >
    {(href) => (
      <a href={href()} class={props.class} title={props.title}>
        {props.children}
      </a>
    )}
  </Show>
)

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
          <Crumb
            href={props.type.href}
            current={props.object === undefined}
            class="inline-flex items-center gap-1.5 rounded-md px-1 py-0.5 text-fg-subtle hover:text-fg data-current:text-fg-strong data-current:font-medium pointer-coarse:min-h-11 pointer-coarse:min-w-11 justify-center"
          >
            {props.type.icon && <props.type.icon size={16} aria-hidden="true" />}
            {/* On phones an object page shows the type by its icon only, leaving room for the object. */}
            <span class={props.object && props.type.icon ? "max-sm:sr-only" : undefined}>
              {props.type.label}
            </span>
          </Crumb>
        </li>
        <Show when={props.object}>
          <li class="flex shrink-0 items-center text-fg-placeholder" aria-hidden="true">
            <Base.Separator />
          </li>
          <li class="flex min-w-0 items-center gap-0.5">
            <Crumb
              current={props.page === undefined && props.after === undefined}
              href={props.objectHref}
              class="flex min-w-0 gap-1 rounded-md px-1 font-medium text-fg-strong"
              title={props.object}
            >
              <Name name={props.object ?? ""} />
            </Crumb>
            <Show when={props.siblings}>
              {(siblings) => (
                <Switcher
                  label={props.switchLabel ?? strings.switchTo(props.type.label)}
                  siblings={siblings()}
                  current={props.object ?? ""}
                  jumpTo={props.jumpTo}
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
              <Crumb
                current={props.pageHref === undefined}
                href={props.pageHref}
                class="rounded-md px-1 text-fg-subtle hover:text-fg data-current:text-fg-strong"
              >
                {props.page}
              </Crumb>
            </li>
            {props.after}
          </Show>
          <Show when={props.page === undefined}>{props.after}</Show>
        </Show>
      </ol>
    </Base>
  )
}

const Switcher = (props: {
  label: string
  siblings: ReadonlyArray<Sibling>
  current: string
  jumpTo: ((query: string) => Sibling | undefined) | undefined
}) => {
  const strings = useStrings()
  const [query, setQuery] = createSignal("")
  const shown = createMemo(() => {
    const typed = query().trim()
    const wanted = typed.toLowerCase()
    // `engineering#34`, `engineering/Onboarding`: the sibling named before `#` or `/`.
    const scope = /^([^\s#/]+)[#/]/.exec(wanted)?.[1]
    const found = props.siblings.filter((sibling) =>
      scope === undefined
        ? `${sibling.label} ${sibling.keywords ?? ""}`.toLowerCase().includes(wanted)
        : (sibling.keywords ?? sibling.label).toLowerCase().startsWith(scope),
    )
    const jump = typed === "" ? undefined : props.jumpTo?.(typed)
    return jump === undefined ? found : [jump, ...found]
  })
  const isCurrent = (sibling: Sibling) => sibling.label === props.current
  const [open, setOpen] = createSignal(false)
  let list: HTMLUListElement | undefined
  // In the search: Enter opens the first project listed, Escape closes at once, typed text or
  // not (ahead of the field's own Escape, which would only clear it).
  const keys = (event: KeyboardEvent) => {
    if (!(event.target instanceof HTMLInputElement)) return
    if (event.key === "Enter") {
      event.preventDefault()
      list?.querySelector("a")?.click()
    } else if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
    }
  }
  return (
    <Popover
      placement="bottom-start"
      label={props.label}
      class="w-switcher p-1.5"
      open={open()}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) setQuery("")
      }}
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
      <div
        ref={(element) => element.addEventListener("keydown", keys, { capture: true })}
        class="contents"
      >
        <SearchField
          size="sm"
          value={query()}
          onValueChange={setQuery}
          aria-label={strings.search}
          placeholder={strings.search}
        />
      </div>
      <ul ref={(element) => (list = element)} class="mt-1.5 flex max-h-72 flex-col overflow-y-auto">
        <For
          each={shown()}
          fallback={<li class="px-2 py-1.5 text-base text-fg-subtle">{strings.noResults}</li>}
        >
          {(sibling) => (
            <li>
              <a
                href={sibling.href}
                onClick={() => setOpen(false)}
                class={cx(item, "hover:bg-tint aria-[current=page]:font-medium")}
                aria-current={isCurrent(sibling) ? "page" : undefined}
              >
                <span class="flex min-w-0 flex-1 gap-1">
                  <Name name={sibling.label} />
                </span>
                {/* The project open now, marked by more than its spoken `aria-current`. */}
                <Show when={isCurrent(sibling)}>
                  <Check size={14} aria-hidden="true" class="shrink-0 text-fg-subtle" />
                </Show>
              </a>
            </li>
          )}
        </For>
      </ul>
    </Popover>
  )
}
