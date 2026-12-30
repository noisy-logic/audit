/**
 * The workspace's tabs, as Obsidian's: one per open doc, pinned ones keep their doc, a middle
 * click or the × closes, the menu pins, splits right or down and reopens what was closed, and a
 * tab dragged onto the pane's edge opens to the side, dropped on another tab it moves there
 * (Alt+Shift+←/→ moves the focused one). Each tab reads its own doc's title; tabs that share one
 * also show their folder.
 */
import type { DocId } from "@audit/domain/ids"
import { IconButton } from "@audit/kit/button"
import { ContextMenu, Menu, type MenuEntry } from "@audit/kit/menu"
import { cx } from "@audit/kit/recipes.ts"
import { docQuery } from "@audit/web-core/docs/queries"
import type { DocTab } from "@audit/web-core/docs/tabs"
import { docHref } from "@audit/web-core/entity-links"
import { plural, t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import ChevronDown from "lucide-solid/icons/chevron-down"
import Pin from "lucide-solid/icons/pin"
import Plus from "lucide-solid/icons/plus"
import X from "lucide-solid/icons/x"
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
  type Accessor,
} from "solid-js"
import { KeptEnd } from "./kept-end.tsx"

export interface TabBarProps {
  readonly tabs: Accessor<ReadonlyArray<DocTab>>
  readonly active: Accessor<string | undefined>
  readonly pinned: Accessor<ReadonlyArray<string>>
  readonly onOpen: (tab: DocTab, focus: boolean) => void
  readonly onClose: (id: DocId) => void
  readonly onCloseOthers: (id: DocId) => void
  readonly onPin: (id: DocId, pinned: boolean) => void
  readonly onSplit: (id: DocId, direction: "right" | "down") => void
  readonly onReopen?: () => void
  readonly onNewTab: () => void
  /** Moves a tab before the tab `before`, or to the end with `null`. */
  readonly onReorder: (id: DocId, before: DocId | null) => void
  /** A tab is being dragged: the workspace shows where it can be dropped. */
  readonly onDragging: (dragging: boolean) => void
}

/**
 * The title a tab shows: its doc's, or what keeps it apart while it loads or is gone. A title
 * another tab shares gets the doc's folder beside it, as Obsidian does.
 */
const TabTitle = (props: {
  id: DocId
  shared: (title: string) => boolean
  onTitle: (title: string | undefined) => void
}) => {
  const doc = useQuery(() => ({ ...docQuery(props.id), staleTime: 60_000 }))
  const title = () => (doc.isSuccess ? doc.data.title : undefined)
  createEffect(() => props.onTitle(title()))
  onCleanup(() => props.onTitle(undefined))
  const folder = () => {
    const current = title()
    if (current === undefined || !props.shared(current)) return undefined
    const parent = doc.data?.path.at(-1)
    return parent === undefined ? t`Top level` : (parent.title ?? "…")
  }
  return (
    <>
      <KeptEnd text={title() ?? (doc.isError ? t`Unavailable doc` : t`Loading…`)} />
      <Show when={folder()}>
        {(name) => (
          <span dir="auto" class="ms-1.5 font-normal text-fg-subtle" data-tab-folder="">
            {name()}
          </span>
        )}
      </Show>
    </>
  )
}

export const TabBar = (props: TabBarProps) => {
  const elements = new Map<string, HTMLElement>()
  const [menuFor, setMenuFor] = createSignal<DocTab>()
  const [titles, setTitles] = createSignal<Readonly<Record<string, string>>>({})
  const shared = (title: string) =>
    Object.values(titles()).filter((other) => other === title).length > 1
  const titleOf = (id: DocId) => (title: string | undefined) =>
    setTitles((current) => {
      if (current[id] === title) return current
      const { [id]: _gone, ...rest } = current
      return title === undefined ? rest : { ...rest, [id]: title }
    })
  /** Where a dragged tab would land: before this tab, or at the end (`null`). */
  const [dropBefore, setDropBefore] = createSignal<DocId | null>()
  let press: { tab: DocTab; x: number; y: number; dragging: boolean } | undefined
  let swallowClick = false
  let strip: HTMLUListElement | undefined

  // Tabs scrolled out of the strip, listed under "N more" so they are not lost past its edge.
  const [outside, setOutside] = createSignal<ReadonlySet<string>>(new Set())
  let watcher: IntersectionObserver | undefined
  onMount(() => {
    watcher = new IntersectionObserver(
      (changes) =>
        setOutside((current) => {
          const next = new Set(current)
          for (const change of changes) {
            const id = (change.target as HTMLElement).dataset.tabId ?? ""
            // By width alone: the strip's scrollbar trims every tab's foot a little.
            if (change.intersectionRect.width < change.boundingClientRect.width - 1) next.add(id)
            else next.delete(id)
          }
          return next
        }),
      { root: strip?.parentElement, threshold: [0, 0.25, 0.5, 0.75, 0.9, 0.95] },
    )
    for (const element of elements.values()) watcher.observe(element)
  })
  onCleanup(() => watcher?.disconnect())
  const hiddenTabs = () => props.tabs().filter((tab) => outside().has(tab.id))

  /** The tab a dragged one would go before, from the pointer; `undefined` off the strip. */
  const insertionAt = (x: number, y: number): DocId | null | undefined => {
    const box = strip?.getBoundingClientRect()
    if (box === undefined || y < box.top - 8 || y > box.bottom + 8) return undefined
    const rtl = getComputedStyle(strip!).direction === "rtl"
    for (const tab of props.tabs()) {
      const element = elements.get(tab.id)?.getBoundingClientRect()
      if (element === undefined) continue
      const middle = element.left + element.width / 2
      if (rtl ? x > middle : x < middle) return tab.id
    }
    return null
  }

  // The open tab in view. On a first load the strip is drawn before its page is on the screen,
  // and nothing off the screen scrolls: it waits until it is there. "N more" coming narrows the
  // strip, so its coming shows the open tab again.
  const overflowing = createMemo(() => outside().size > 0)
  createEffect(() => {
    const id = props.active()
    overflowing()
    if (id === undefined) return
    const reveal = () => {
      const element = elements.get(id)
      if (element === undefined || props.active() !== id) return
      if (element.isConnected) element.scrollIntoView({ block: "nearest", inline: "nearest" })
      else requestAnimationFrame(reveal)
    }
    requestAnimationFrame(reveal)
  })

  const onMove = (event: PointerEvent) => {
    if (press === undefined) return
    if (!press.dragging) {
      if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < 6) return
      press.dragging = true
      props.onDragging(true)
    }
    setDropBefore(insertionAt(event.clientX, event.clientY))
  }
  const onUp = (event: PointerEvent) => {
    const pressed = press
    press = undefined
    window.removeEventListener("pointermove", onMove)
    window.removeEventListener("pointerup", onUp)
    const before = dropBefore()
    setDropBefore(undefined)
    if (pressed?.dragging !== true) return
    // Read before the drop zone is taken away.
    const zone = document
      .elementFromPoint(event.clientX, event.clientY)
      ?.closest("[data-split-zone]")
    props.onDragging(false)
    swallowClick = true
    setTimeout(() => (swallowClick = false), 0)
    if (zone !== null && zone !== undefined) props.onSplit(pressed.tab.id, "right")
    else if (before !== undefined && before !== pressed.tab.id)
      props.onReorder(pressed.tab.id, before)
  }

  /** Alt+Shift+←/→ on a tab moves it one place, in reading order. */
  const moveByKey = (event: KeyboardEvent, tab: DocTab) => {
    if (!event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey) return
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return
    event.preventDefault()
    const rtl = getComputedStyle(event.currentTarget as Element).direction === "rtl"
    shift(tab, (event.key === "ArrowRight") !== rtl ? 1 : -1)
    requestAnimationFrame(() => elements.get(tab.id)?.querySelector("a")?.focus())
  }
  onCleanup(() => {
    window.removeEventListener("pointermove", onMove)
    window.removeEventListener("pointerup", onUp)
  })

  const shift = (tab: DocTab, by: -1 | 1) => {
    const list = props.tabs()
    const index = list.findIndex((candidate) => candidate.id === tab.id)
    if (by === 1 && index < list.length - 1) props.onReorder(tab.id, list[index + 2]?.id ?? null)
    else if (by === -1 && index > 0) props.onReorder(tab.id, list[index - 1]!.id)
  }

  const entries = (): ReadonlyArray<MenuEntry> => {
    const tab = menuFor()
    if (tab === undefined) return []
    const pinned = props.pinned().includes(tab.id)
    return [
      pinned
        ? { label: t`Unpin`, onSelect: () => props.onPin(tab.id, false) }
        : { label: t`Pin`, onSelect: () => props.onPin(tab.id, true) },
      { type: "separator" },
      { label: t`Move left`, shortcut: "Alt Shift ←", onSelect: () => shift(tab, -1) },
      { label: t`Move right`, shortcut: "Alt Shift →", onSelect: () => shift(tab, 1) },
      { type: "separator" },
      { label: t`Split right`, onSelect: () => props.onSplit(tab.id, "right") },
      { label: t`Split down`, onSelect: () => props.onSplit(tab.id, "down") },
      { type: "separator" },
      {
        label: t`Copy link`,
        onSelect: () =>
          void navigator.clipboard?.writeText(
            new URL(docHref(tab.id, tab.projectSlug), location.origin).href,
          ),
      },
      { type: "separator" },
      { label: t`Close`, onSelect: () => props.onClose(tab.id) },
      { label: t`Close others`, onSelect: () => props.onCloseOthers(tab.id) },
      ...(props.onReopen === undefined
        ? []
        : [{ label: t`Reopen closed tab`, onSelect: props.onReopen }]),
    ]
  }

  return (
    <nav
      aria-label={t`Open docs`}
      class="flex h-10 min-w-0 shrink-0 items-end gap-1 px-2 pointer-coarse:h-12"
    >
      <ContextMenu
        label={t`Tab actions`}
        entries={entries()}
        class="min-w-0 overflow-x-auto [scrollbar-width:thin]"
        accepts={(target) => {
          const id = target.closest<HTMLElement>("[data-tab-id]")?.dataset.tabId
          const tab = props.tabs().find((candidate) => candidate.id === id)
          setMenuFor(tab)
          return tab !== undefined
        }}
      >
        {/* Tabs share the width, as Obsidian's do, down to about 12 characters each; past that the strip scrolls. */}
        <ul ref={(element) => (strip = element)} class="flex items-end gap-0.5">
          <For each={props.tabs()}>
            {(tab) => {
              const active = () => props.active() === tab.id
              const pinned = () => props.pinned().includes(tab.id)
              return (
                <li
                  ref={(element) => {
                    elements.set(tab.id, element)
                    watcher?.observe(element)
                    onCleanup(() => {
                      elements.delete(tab.id)
                      watcher?.unobserve(element)
                      setOutside((current) => {
                        if (!current.has(tab.id)) return current
                        const next = new Set(current)
                        next.delete(tab.id)
                        return next
                      })
                    })
                  }}
                  data-tab-id={tab.id}
                  title={titles()[tab.id]}
                  class={cx(
                    "group relative flex h-9 w-44 min-w-36 items-center rounded-t-lg text-sm pointer-coarse:h-11",
                    dropBefore() === tab.id &&
                      "before:absolute before:inset-y-1.5 before:-start-0.5 before:w-0.5 before:rounded-full before:bg-focus",
                    active()
                      ? "bg-surface font-medium text-fg ring-1 ring-line [clip-path:inset(-1px_-1px_0_-1px)]"
                      : "text-fg-subtle hover:bg-tint hover:text-fg",
                  )}
                >
                  <a
                    href={docHref(tab.id, tab.projectSlug)}
                    draggable={false}
                    aria-current={active() ? "page" : undefined}
                    class="flex h-full min-w-0 flex-1 items-center ps-3 pe-1 outline-none focus-visible:rounded-t-lg focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus"
                    onPointerDown={(event) => {
                      if (event.button !== 0) return
                      press = { tab, x: event.clientX, y: event.clientY, dragging: false }
                      window.addEventListener("pointermove", onMove)
                      window.addEventListener("pointerup", onUp)
                    }}
                    onClick={(event) => {
                      event.preventDefault()
                      if (swallowClick) return
                      props.onOpen(tab, true)
                    }}
                    onKeyDown={(event) => moveByKey(event, tab)}
                    onAuxClick={(event) => {
                      if (event.button !== 1) return
                      event.preventDefault()
                      props.onClose(tab.id)
                    }}
                  >
                    <span class="flex min-w-0 flex-1">
                      <TabTitle id={tab.id} shared={shared} onTitle={titleOf(tab.id)} />
                    </span>
                  </a>
                  <TabEnd
                    tab={tab}
                    pinned={pinned()}
                    active={active()}
                    onUnpin={() => props.onPin(tab.id, false)}
                    onClose={() => props.onClose(tab.id)}
                  />
                </li>
              )
            }}
          </For>
          {/* No doc open (a new tab, or `/docs` with tabs kept): the strip says so, as Obsidian's. */}
          <Show when={props.active() === undefined && props.tabs().length > 0}>
            <li
              aria-current="page"
              class="flex h-9 w-44 min-w-36 items-center rounded-t-lg bg-surface ps-3 text-sm font-medium text-fg ring-1 ring-line [clip-path:inset(-1px_-1px_0_-1px)] pointer-coarse:h-11"
            >
              {t`New tab`}
            </li>
          </Show>
        </ul>
      </ContextMenu>
      <Show when={dropBefore() === null}>
        <span aria-hidden="true" class="mb-1.5 h-6 w-0.5 shrink-0 rounded-full bg-focus" />
      </Show>
      <Show when={hiddenTabs().length > 0}>
        <Menu
          entries={hiddenTabs().map((tab) => ({
            label: titles()[tab.id] ?? t`Loading…`,
            onSelect: () => props.onOpen(tab, true),
          }))}
          trigger={(trigger) => (
            <button
              {...trigger}
              type="button"
              aria-label={plural(hiddenTabs().length, {
                one: "# more tab",
                other: "# more tabs",
              })}
              class={cx(
                "mb-1 flex h-7 shrink-0 items-center gap-0.5 rounded-md px-1.5 text-sm whitespace-nowrap text-fg-subtle outline-none hover:bg-tint hover:text-fg focus-visible:ring-2 focus-visible:ring-focus pointer-coarse:h-11",
              )}
            >
              {t`${hiddenTabs().length} more`}
              <ChevronDown size={14} aria-hidden="true" />
            </button>
          )}
        />
      </Show>
      <IconButton
        label={t`New tab`}
        icon={Plus}
        size="sm"
        class="mb-1 shrink-0"
        onClick={() => props.onNewTab()}
      />
    </nav>
  )
}

/**
 * A tab's end: the pin of a pinned tab, which unpins it, else its ×. Named after the doc so each
 * is told apart.
 */
const TabEnd = (props: {
  tab: DocTab
  pinned: boolean
  active: boolean
  onUnpin: () => void
  onClose: () => void
}) => {
  const doc = useQuery(() => ({ ...docQuery(props.tab.id), staleTime: 60_000 }))
  const title = () => (doc.isSuccess ? doc.data.title : t`tab`)
  return (
    <Show
      when={props.pinned}
      fallback={
        <button
          type="button"
          aria-label={t`Close ${title()}`}
          class={cx(
            "me-1 flex size-6 shrink-0 items-center justify-center rounded-md hover:bg-fill pointer-coarse:size-11",
            props.active
              ? "opacity-100"
              : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100",
          )}
          onClick={() => props.onClose()}
        >
          <X size={14} aria-hidden="true" />
        </button>
      }
    >
      <button
        type="button"
        aria-label={t`Unpin ${title()}`}
        class="me-1 flex size-6 shrink-0 items-center justify-center rounded-md text-fg-subtle hover:bg-fill pointer-coarse:size-11"
        onClick={() => props.onUnpin()}
      >
        <Pin size={14} aria-hidden="true" />
      </button>
    </Show>
  )
}
