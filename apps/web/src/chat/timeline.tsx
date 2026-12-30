/**
 * A conversation's messages: a virtual list over the run the channel window holds, with day
 * separators, the "New" line, grouped messages and what is still being sent. It loads a page up
 * or down as the reader nears either end, and nothing moves what is being read: an older page,
 * a message measured taller, a new message while reading back all keep the first message in view
 * where it was. At the bottom, it follows new messages.
 */
import type { Message } from "@audit/domain/chat/schema"
import type { FileRef } from "@audit/domain/files/schema"
import type { MessageId } from "@audit/domain/ids"
import { Avatar } from "@audit/kit/avatar"
import { Button } from "@audit/kit/button"
import { ContextMenu, type MenuEntry } from "@audit/kit/menu"
import { createAttachedRef } from "@audit/kit/attached.ts"
import { cx } from "@audit/kit/recipes.ts"
import { Spinner } from "@audit/kit/spinner"
import { createVirtualRows } from "@audit/kit/virtualizer.ts"
import { discardMessage, outbox, retryMessage, type Outgoing } from "@audit/web-core/chat/outbox"
import { buildRows, newFromOthers, type Row } from "@audit/web-core/chat/timeline"
import type { ChannelWindow } from "@audit/web-core/chat/window"
import { t } from "@lingui/core/macro"
import ArrowDown from "lucide-solid/icons/arrow-down"
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  on,
  onCleanup,
  onMount,
  Show,
  untrack,
} from "solid-js"
import { fromStore, useReducedMotion } from "../lib/reactive.ts"
import { RichTextGroup, RichTextView } from "../editor/index.ts"
import { useWindow } from "./chat-data.ts"
import { MessageRow, reactionEntries } from "./message-row.tsx"

/** How close to an end (px) the next page is asked for. */
const LOAD_AHEAD = 800
/** How close to the bottom (px) still counts as reading the newest. */
const AT_BOTTOM = 48
/** How long (ms) after an input the view still counts as moved by the reader; a glide renews it. */
const READER_MOVES_MS = 700
/** How long (ms) new rows may take to draw in one frame; the rest come in the next frames. */
const ROWS_PER_FRAME_MS = 8

/**
 * New rows a frame may take. A turn of the wheel, End or a page that lands brings a screenful of
 * rows at once, and drawn in one go they froze the page: past the budget, a row is drawn in a
 * following frame, holding its known height until then. At least one row is drawn a frame.
 */
const createPacer = () => {
  let since: number | undefined
  let queued = false
  const waiting: Array<() => void> = []
  const frame = () => {
    queued = false
    since = undefined
    while (waiting.length > 0 && take()) waiting.shift()?.()
  }
  const queue = () => {
    if (queued) return
    queued = true
    requestAnimationFrame(frame)
  }
  /** Whether a row may be drawn now; the first asks of a frame start its clock. */
  const take = () => {
    const now = performance.now()
    since ??= now
    queue()
    return now - since < ROWS_PER_FRAME_MS
  }
  return {
    take,
    later: (draw: () => void) => {
      waiting.push(draw)
      queue()
    },
  }
}

/**
 * A message still being sent. `compact` when it follows the person's own message or another
 * unsent one: else it starts a group under their name, never under the previous author's.
 */
type TimelineRow =
  | Row
  | { readonly kind: "outgoing"; readonly item: Outgoing; readonly compact: boolean }

/** What Tab may reach, in document order. */
const TABBABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [contenteditable="true"], [tabindex]:not([tabindex="-1"])'
const tabbables = (within: ParentNode) =>
  [...within.querySelectorAll<HTMLElement>(TABBABLE)].filter(
    (element) => element.tabIndex >= 0 && element.getClientRects().length > 0,
  )

const keyOf = (row: TimelineRow): string => {
  switch (row.kind) {
    case "message":
      return row.message.id
    case "day":
      return `day:${row.day}`
    case "outgoing":
      return row.item.key
    default:
      return row.kind
  }
}

/** A line of a message's text, and the average width of one of its characters (px). */
const TEXT_LINE = 21
const TEXT_CHAR = 7.1
/** Beside a message's text: the row's padding, the avatar's column and the gap (px). */
const TEXT_ASIDE = 84
/** Around it: the name line with the row's padding, or the padding of a message that continues. */
const HEADED_ROW = 29
const COMPACT_ROW = 4
/** The reactions' row, the replies' link. */
const ROW_EXTRA = 32

/**
 * A message row's height before it is drawn, from its text wrapped at `width` (the list's): close
 * enough that putting the view at the bottom of a conversation that opens lands there, instead of
 * moving again as each row drawn there turns out taller than guessed.
 */
const messageHeight = (row: Extract<Row, { kind: "message" }>, width: number): number => {
  const perLine = Math.max(1, (width - TEXT_ASIDE) / TEXT_CHAR)
  const lines = row.message.bodyText
    .split("\n")
    .reduce((sum, paragraph) => sum + Math.max(1, Math.ceil(paragraph.length / perLine)), 0)
  return (
    (row.compact ? COMPACT_ROW : HEADED_ROW) +
    lines * TEXT_LINE +
    (row.message.reactions.length > 0 ? ROW_EXTRA : 0) +
    (row.message.replyCount > 0 ? ROW_EXTRA : 0)
  )
}

const estimate = (row: TimelineRow | undefined, width: number): number => {
  switch (row?.kind) {
    case "message":
      return messageHeight(row, width)
    case "day":
      return 40
    case "divider":
      return 28
    case "intro":
      return 112
    default:
      return 52
  }
}

export interface TimelineProps {
  readonly window: ChannelWindow
  /** `#design` or the people of a direct conversation: names the region and the start. */
  readonly title: string
  readonly meId: string
  readonly meName: string
  /** Where the person had read to when the conversation opened; the "New" line follows it. */
  readonly lastReadId: string | null
  /** A message a link points at: scrolled to and lit for a moment. */
  readonly highlight?: MessageId
  readonly readOnly?: boolean
  /** No "New" line: an administrator's look has no read position. */
  readonly noUnread?: boolean
  readonly editingId?: string
  readonly menu?: (message: Message) => ReadonlyArray<MenuEntry>
  readonly onReply?: (message: Message, button: HTMLElement) => void
  readonly onEditEnd?: (message: Message) => void
  readonly upload?: (file: File) => Promise<FileRef>
  /** The newest message is in view, the page is visible: what the screen marks read. */
  readonly onReadNewest?: (message: Message) => void
  /**
   * A character typed on the messages: the message field takes focus with it, as typing does in
   * any chat. Answers whether it was taken.
   */
  readonly onType?: (text: string) => boolean
  readonly ref?: (element: HTMLElement) => void
}

export const Timeline = (props: TimelineProps) => {
  const state = useWindow(props.window)
  const pending = fromStore(outbox)
  const reducedMotion = useReducedMotion()
  // Handed on once in the document: measured before, the list would draw nothing for good.
  const [scroller, attachScroller] = createAttachedRef<HTMLElement>()
  const [stuck, setStuck] = createSignal(true)
  const [below, setBelow] = createSignal(0)
  const [lit, setLit] = createSignal<string>()
  /** The person sent a message here: what came before it is answered, no longer new. */
  const [answered, setAnswered] = createSignal(false)
  const mineWaiting = createMemo(() =>
    pending().filter((item) => item.channelId === props.window.channelId),
  )

  const rows = createMemo((): ReadonlyArray<TimelineRow> => {
    const current = state()
    const all: TimelineRow[] = buildRows(
      current.messages,
      props.lastReadId,
      props.meId,
      { today: t`Today`, yesterday: t`Yesterday` },
      current.status === "ready" && !current.hasOlder,
    )
    const built = props.noUnread || answered() ? all.filter((row) => row.kind !== "divider") : all
    if (current.hasNewer) return built
    const mine = mineWaiting()
    if (mine.length === 0) return built
    const last = built.at(-1)
    const afterMine =
      last?.kind === "message" &&
      last.message.author.id === props.meId &&
      last.message.deletedAt === null
    return [
      ...built,
      ...mine.map((item, index) => ({
        kind: "outgoing" as const,
        item,
        compact: index > 0 || afterMine,
      })),
    ]
  })
  // Changes only when rows come, go or move: a flag or a loading state rebuilds the rows with the
  // same keys, and must not lay the list out again or put the view back where it was read.
  const keys = createMemo(() => rows().map(keyOf), [], {
    equals: (a, b) => a.length === b.length && a.every((key, index) => key === b[index]),
  })
  const indexOf = createMemo(() => new Map(keys().map((key, index) => [key, index])))

  // Before the list is drawn, a phone's width: the narrowest it shows at.
  const listWidth = createMemo(() => scroller()?.clientWidth ?? 375)
  const virtual = createVirtualRows<HTMLElement>({
    get count() {
      return keys().length
    },
    getScrollElement: () => scroller() ?? null,
    // The list's width, read once it is drawn: what a message's text wraps at.
    estimateSize: (index) => estimate(rows()[index], listWidth()),
    // A new function for each set of keys: the virtualizer lays its rows out again only when the
    // count or this function changes, and a full run that drops its newest page as it loads an
    // older one keeps its count while every row moves.
    get getItemKey() {
      const list = keys()
      return (index: number) => list[index] ?? index
    },
    overscan: 5,
    paddingEnd: 12,
    // An image that loads, an edit or a reaction above the view never moves what is read.
    steady: true,
  })
  const instance = virtual.instance
  const starts = createMemo(
    () => new Map(virtual.rows().map((row) => [row.key as string, row.start])),
  )
  const shownKeys = createMemo(() => virtual.rows().map((row) => row.key as string), [], {
    equals: (a, b) => a.length === b.length && a.every((key, index) => key === b[index]),
  })

  const pacer = createPacer()
  /** A row drawn now, or in a following frame when this one has drawn enough (see the pacer). */
  const paced = () => {
    const [drawn, setDrawn] = createSignal(pacer.take())
    if (!drawn()) {
      let alive = true
      onCleanup(() => (alive = false))
      pacer.later(() => alive && setDrawn(true))
    }
    return drawn
  }

  /** The first message whose top is in view, and how far below the top: what is being read. */
  let anchor: { key: string; offset: number } | undefined
  // From the position the list last heard of, not the element's: reading the element's right
  // after rows were drawn lays the page out there and then, for every row measured.
  const readAnchor = () => {
    const top = instance.scrollOffset
    if (top === null) return
    const list = rows()
    for (const item of instance.getVirtualItems()) {
      if (item.end <= top) continue
      if (list[item.index]?.kind !== "message") continue
      anchor = { key: item.key as string, offset: item.start - top }
      return
    }
    anchor = undefined
  }

  /**
   * When the reader last moved the view (wheel, touch, keys, the scroll bar), or it still glided
   * from that. Only that leaves the bottom: the list's own moves (a row measured above the view,
   * the sizer catching up with rows measured below) put the end farther away for a moment too.
   */
  let readerAt = Number.NEGATIVE_INFINITY
  const readerMoves = () => performance.now() - readerAt < READER_MOVES_MS
  /** Where the view was when it was last put at the bottom. */
  let restedAt = 0
  // Straight to the end of the sizer, as a reader's scroll would: rows drawn there are measured,
  // the sizer changes, and the effect below follows it again until it rests.
  const toBottom = () => {
    const element = scroller()
    if (element === undefined) return
    element.scrollTop = element.scrollHeight
    restedAt = element.scrollTop
    readerAt = Number.NEGATIVE_INFINITY
  }

  // Each change of the layout: follow the newest at the bottom; else, when rows came or went,
  // put the message read back where it was, and when only heights or the range changed, take
  // where it is now. Rows measured at the top of the view (not above it) move it without a
  // scroll, so a position taken at the last scroll could be a few pixels off by the next page.
  const ready = createMemo(() => state().status === "ready")
  let opened = -1
  let laidOut: ReadonlyArray<string> | undefined
  createEffect(() => {
    virtual.rows()
    const now = keys()
    const element = scroller()
    if (element === undefined || !ready()) return
    const before = laidOut
    laidOut = now
    untrack(() => follow(element, now, before))
  })
  const follow = (
    element: HTMLElement,
    now: ReadonlyArray<string>,
    before: ReadonlyArray<string> | undefined,
  ) => {
    const current = state()
    if (opened !== current.epoch) {
      opened = current.epoch
      anchor = undefined
      place()
      return
    }
    if (stuck()) {
      const fromBottom = element.scrollHeight - element.scrollTop - element.clientHeight
      if (fromBottom < 1) return
      // The layout changes with the reader's scroll up, which starts with a pixel or two (Page Up
      // and the wheel glide): put back at the bottom then, it would never get away from it.
      if (readerMoves() && element.scrollTop < restedAt - 0.5) {
        if (fromBottom > AT_BOTTOM) setStuck(false)
        return
      }
      // A row that grows at the bottom (an image loading in the newest message) stays in view.
      if (!current.hasNewer) toBottom()
      return
    }
    if (now === before) return readAnchor()
    if (anchor === undefined) return
    const index = indexOf().get(anchor.key)
    if (index === undefined) return
    // Read through the virtual items: they bring the measurements up to the new rows first.
    instance.getVirtualItems()
    const start = instance.measurementsCache[index]?.start
    if (start === undefined) return
    const target = start - anchor.offset
    if (Math.abs(element.scrollTop - target) > 0.5) element.scrollTop = target
    queueMicrotask(loadAhead)
    // Someone else's new messages below while reading back: counted for the Jump button.
    if (before !== undefined && now.length > before.length && now.at(-1) !== before.at(-1)) {
      const old = new Set(before)
      const added = newFromOthers(rows(), (index) => old.has(now[index]!), props.meId)
      if (added > 0) setBelow((count) => count + added)
    }
  }

  let unlight: number | undefined
  onCleanup(() => window.clearTimeout(unlight))

  /** Where a conversation opens: its linked message, its "New" line, or its newest message. */
  const place = () => {
    const highlight = props.highlight
    const linked = highlight === undefined ? undefined : indexOf().get(highlight)
    if (linked !== undefined) {
      setStuck(false)
      instance.scrollToIndex(linked, { align: "center" })
      setLit(highlight)
      window.clearTimeout(unlight)
      unlight = window.setTimeout(() => setLit(undefined), reducedMotion() ? 4000 : 2500)
      return
    }
    const divider = indexOf().get("divider")
    // Only when the unread start would be off screen from the bottom: a few new messages show anyway.
    if (divider !== undefined && divider < keys().length - 6) {
      setStuck(false)
      instance.scrollToIndex(divider, { align: "start" })
      return
    }
    setStuck(true)
    toBottom()
  }

  const onScroll = () => {
    const element = scroller()
    if (element === undefined) return
    const fromBottom = element.scrollHeight - element.scrollTop - element.clientHeight
    const atBottom = fromBottom <= AT_BOTTOM && !state().hasNewer
    const moving = readerMoves()
    if (atBottom || !stuck() || moving) setStuck(atBottom)
    if (atBottom) setBelow(0)
    if (fromBottom < 1) {
      restedAt = element.scrollTop
      readerAt = Number.NEGATIVE_INFINITY
    } else if (moving) readerAt = performance.now()
    readAnchor()
    loadAhead()
  }

  /** Asks for the next page when an end is near: after a scroll, and after a page landed. */
  const loadAhead = () => {
    const element = scroller()
    const current = state()
    if (element === undefined || current.status !== "ready") return
    const fromBottom = element.scrollHeight - element.scrollTop - element.clientHeight
    if (element.scrollTop < LOAD_AHEAD && current.hasOlder) void props.window.loadOlder()
    if (fromBottom < LOAD_AHEAD && current.hasNewer) void props.window.loadNewer()
  }

  // Marks read once the newest message is on screen in a visible page.
  createEffect(() => {
    if (!stuck() || state().hasNewer) return
    const newest = state().messages.at(-1)
    if (newest !== undefined && document.visibilityState === "visible") props.onReadNewest?.(newest)
  })
  onMount(() => {
    const visible = () => {
      const newest = state().messages.at(-1)
      if (stuck() && newest !== undefined && document.visibilityState === "visible") {
        props.onReadNewest?.(newest)
      }
    }
    document.addEventListener("visibilitychange", visible)
    onCleanup(() => document.removeEventListener("visibilitychange", visible))
  })

  const jumpToNewest = () => {
    setBelow(0)
    if (state().hasNewer) {
      setStuck(true)
      void props.window.open()
      return
    }
    setStuck(true)
    toBottom()
  }
  // A message sent from here goes to the end, where it shows; the "New" line and the count go.
  let waiting = new Set(untrack(mineWaiting).map((item) => item.key))
  createEffect(() => {
    const keys = mineWaiting().map((item) => item.key)
    const sent = keys.some((key) => !waiting.has(key))
    waiting = new Set(keys)
    if (!sent) return
    untrack(() => {
      setAnswered(true)
      jumpToNewest()
    })
  })
  const unreadAbove = createMemo(() => {
    const divider = indexOf().get("divider")
    if (divider === undefined) return false
    const first = virtual.rows()[0]
    return first !== undefined && divider < first.index
  })

  /**
   * From a message or one of its buttons, the arrows go to the message before or after it, so
   * the keyboard reads the conversation one message at a time instead of tabbing through every
   * message's actions. Rows not drawn yet are scrolled to first.
   */
  const stepMessage = (event: KeyboardEvent) => {
    const target = event.target
    if (!(target instanceof HTMLElement) || target.isContentEditable) return
    const article = target.closest<HTMLElement>("article[data-message-id]")
    const from = article === null ? undefined : indexOf().get(article.dataset.messageId ?? "")
    if (from === undefined) return
    const list = rows()
    const direction = event.key === "ArrowDown" ? 1 : -1
    let index = from + direction
    while (index >= 0 && index < list.length && list[index]?.kind !== "message") index += direction
    const next = list[index]
    if (next?.kind !== "message") return
    event.preventDefault()
    instance.scrollToIndex(index, { align: "auto" })
    requestAnimationFrame(() =>
      scroller()
        ?.querySelector<HTMLElement>(`article[data-message-id="${next.message.id}"]`)
        ?.focus({ preventScroll: true }),
    )
  }

  /**
   * Tab passes the messages in one stop, as a list box does: from the region or a message's
   * last button it goes on to what follows the messages (the message field), and Shift+Tab goes
   * back from a message's first button to the message, then to the region. A message's own
   * buttons and links are reached from it with Tab; the others' never are.
   */
  const tabThrough = (event: KeyboardEvent, region: HTMLElement) => {
    const target = event.target
    if (!(target instanceof HTMLElement) || target.isContentEditable) return
    const article = target.closest<HTMLElement>("article[data-message-id]")
    if (event.shiftKey) {
      if (article === null || target === region) return
      event.preventDefault()
      const inside = tabbables(article)
      if (target === article) region.focus({ preventScroll: true })
      else if (target === inside[0]) article.focus({ preventScroll: true })
      else inside[inside.indexOf(target) - 1]?.focus()
      return
    }
    if (article !== null && target !== region) {
      const inside = tabbables(article)
      const at = target === article ? -1 : inside.indexOf(target)
      if (at < inside.length - 1) {
        event.preventDefault()
        inside[at + 1]?.focus()
        return
      }
    }
    const all = tabbables(document)
    const next = all.find(
      (element) =>
        !region.contains(element) &&
        region.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING,
    )
    if (next === undefined) return
    event.preventDefault()
    next.focus()
  }

  /** From the region itself, the arrows go into the messages: the newest or oldest in view. */
  const enterMessages = (event: KeyboardEvent, region: HTMLElement) => {
    const box = region.getBoundingClientRect()
    const shown = [...region.querySelectorAll<HTMLElement>("article[data-message-id]")].filter(
      (article) => {
        const rect = article.getBoundingClientRect()
        return rect.bottom > box.top && rect.top < box.bottom
      },
    )
    const target = event.key === "ArrowUp" ? shown.at(-1) : shown[0]
    if (target === undefined) return
    event.preventDefault()
    target.focus({ preventScroll: true })
  }

  let openMenu: ((anchor: HTMLElement, fromKeyboard: boolean) => void) | undefined
  let menuFor: Message | undefined
  /** The last "Add reaction" button pressed: the menu opened on it offers the reactions. */
  let reactButton: HTMLElement | undefined
  const [reacting, setReacting] = createSignal(false)
  // Deleted from its menu, the message loses the button that held focus (or its whole row): focus
  // goes on to the next message, else the one before, else the list, never to the page.
  createEffect(
    on(
      rows,
      (now) => {
        const id = menuFor?.id
        if (id === undefined || menuFor?.deletedAt !== null) return
        const index = indexOf().get(id)
        const row = index === undefined ? undefined : now[index]
        if (row?.kind === "message" && row.message.deletedAt === null) return
        menuFor = undefined
        queueMicrotask(() => {
          const region = scroller()
          const active = document.activeElement
          if (region === undefined || (active !== null && active !== document.body)) return
          const articles = [...region.querySelectorAll<HTMLElement>("article[data-message-id]")]
          // Ids sort as the messages were written.
          const later = articles.find((article) => (article.dataset["messageId"] ?? "") > id)
          const earlier = articles.findLast((article) => (article.dataset["messageId"] ?? "") < id)
          ;(later ?? earlier ?? region).focus({ preventScroll: true })
        })
      },
      { defer: true },
    ),
  )
  const messageOf = (target: Element) => {
    const id = target.closest("[data-message-id]")?.getAttribute("data-message-id")
    const index = id === null || id === undefined ? undefined : indexOf().get(id)
    const row = index === undefined ? undefined : rows()[index]
    return row?.kind === "message" ? row.message : undefined
  }

  /**
   * One row, drawn once for its key and following its changes (an edit, a reaction, joining the
   * group above): a key names one row of one kind for good, so focus and hover inside it stay
   * when a page lands or a message changes, and a change redraws only what changed.
   */
  const rowView = (key: string) => {
    const row = createMemo(() => {
      const index = indexOf().get(key)
      return index === undefined ? undefined : rows()[index]
    })
    const first = untrack(row)
    switch (first?.kind) {
      case undefined:
        return null
      case "intro":
        return (
          <div class="px-5 pt-10 pb-4">
            <p class="text-lg font-semibold text-fg-strong" dir="auto">
              {props.title}
            </p>
            <p
              class="text-sm text-fg-subtle"
              dir="auto"
            >{t`This is the very beginning of ${props.title}.`}</p>
          </div>
        )
      case "day":
        return <DaySeparator label={first.label} />
      case "divider":
        // Neutral and strong: red means late or dangerous elsewhere in the app.
        return (
          <div
            class="flex items-center gap-3 px-5 py-1"
            role="separator"
            aria-label={t`New messages`}
          >
            <span class="h-px flex-1 bg-control" />
            <span class="text-xs font-semibold text-fg-strong">{t`New`}</span>
          </div>
        )
      case "outgoing": {
        const current = () => {
          const now = row()
          return now?.kind === "outgoing" ? now : first
        }
        return <OutgoingRow item={current().item} compact={current().compact} name={props.meName} />
      }
      case "message": {
        const current = () => {
          const now = row()
          return now?.kind === "message" ? now : first
        }
        return (
          <MessageRow
            message={current().message}
            compact={current().compact}
            readOnly={props.readOnly}
            highlighted={lit() === key}
            editing={props.editingId === key}
            upload={props.upload}
            onReply={
              props.onReply === undefined
                ? undefined
                : (button) => props.onReply?.(current().message, button)
            }
            onReact={(button, fromKeyboard) => {
              reactButton = button
              openMenu?.(button, fromKeyboard)
            }}
            onMore={(button, fromKeyboard) => openMenu?.(button, fromKeyboard)}
            onEditEnd={() => props.onEditEnd?.(current().message)}
          />
        )
      }
    }
  }

  return (
    <div class="relative flex min-h-0 flex-1 flex-col">
      <ContextMenu
        label={reacting() ? t`Add reaction` : t`Message actions`}
        entries={
          menuFor === undefined || props.menu === undefined
            ? []
            : reacting()
              ? reactionEntries(menuFor)
              : props.menu(menuFor)
        }
        accepts={(target) => {
          if (props.readOnly || props.menu === undefined) return false
          setReacting(reactButton?.contains(target) === true)
          menuFor = messageOf(target)
          return menuFor !== undefined && menuFor.deletedAt === null
        }}
        opener={(open) => (openMenu = open)}
        class="flex min-h-0 flex-1 flex-col"
      >
        {/* The focusable scrolling region reads its own keys: End and the arrows between messages. */}
        {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
        <section
          ref={(element) => {
            attachScroller(element)
            // The reader's own moves (see `readerAt`).
            const moved = () => (readerAt = performance.now())
            for (const type of ["wheel", "touchmove", "keydown", "pointerdown"])
              element.addEventListener(type, moved, { passive: true })
            // Shift+Tab from the message field lands on the region, one stop, not on the last
            // button of the newest message. Focus handed to a button (a thread that closes)
            // stays where it is sent.
            let tabbing = false
            const onTab = (event: KeyboardEvent) => {
              if (event.key !== "Tab") return
              tabbing = true
              setTimeout(() => (tabbing = false), 0)
            }
            document.addEventListener("keydown", onTab, true)
            onCleanup(() => document.removeEventListener("keydown", onTab, true))
            element.addEventListener("focusin", (event) => {
              const from = event.relatedTarget
              if (!tabbing || event.target === element || !(from instanceof Node)) return
              if (element.contains(from)) return
              element.focus({ preventScroll: true })
            })
            props.ref?.(element)
          }}
          aria-label={t`Messages in ${props.title}`}
          // A scrolling region takes focus, so Page Up and Home read back from the keyboard.
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
          tabIndex={0}
          onScroll={onScroll}
          onKeyDown={(event) => {
            // End reaches the newest message, not the end of the pages held: from far back it
            // opens the newest page at once instead of loading every page in between.
            if (event.key === "End" && event.target === event.currentTarget && state().hasNewer) {
              event.preventDefault()
              jumpToNewest()
              return
            }
            // Home goes to the top at once: an animated scroll stops where a row measured on the
            // way corrects the position, short of the top.
            if (event.key === "Home" && event.target === event.currentTarget) {
              event.preventDefault()
              event.currentTarget.scrollTop = 0
              return
            }
            if (event.key === "Tab" && !event.altKey && !event.ctrlKey && !event.metaKey) {
              tabThrough(event, event.currentTarget)
              return
            }
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              if (event.target === event.currentTarget) enterMessages(event, event.currentTarget)
              else stepMessage(event)
              return
            }
            // A character typed on the messages goes to the message field, with focus.
            const target = event.target as HTMLElement
            if (
              event.key.length === 1 &&
              event.key !== " " &&
              !event.ctrlKey &&
              !event.metaKey &&
              !event.altKey &&
              !event.isComposing &&
              !target.isContentEditable &&
              !(target instanceof HTMLInputElement) &&
              props.onType?.(event.key) === true
            )
              event.preventDefault()
          }}
          class="min-h-0 flex-1 overflow-y-auto overscroll-contain focus-inset [overflow-anchor:none]"
        >
          <RichTextGroup>
            <div class="relative w-full" style={{ height: `${virtual.total()}px` }}>
              <For each={shownKeys()}>
                {(key) => {
                  const drawn = paced()
                  // Until drawn, the height the list has for the row: nothing moves when it comes.
                  const held = instance.measurementsCache[indexOf().get(key) ?? -1]?.size ?? 0
                  return (
                    <div
                      // Measured by the row it draws, never by its place: a page that lands moves
                      // every row, and a height read by place went to the row that took it, on top
                      // of its neighbour. Observed even while the page is out of the document (a
                      // route still loading): its size is taken once it is laid out.
                      ref={(element) => virtual.measure(element, key)}
                      class="absolute inset-x-0 top-0"
                      style={{ transform: `translateY(${starts().get(key) ?? 0}px)` }}
                    >
                      <Show when={drawn()} fallback={<div style={{ height: `${held}px` }} />}>
                        {rowView(key)}
                      </Show>
                    </div>
                  )
                }}
              </For>
            </div>
          </RichTextGroup>
        </section>
      </ContextMenu>
      <Show when={state().loadingOlder}>
        <p class="pointer-events-none absolute inset-x-0 top-2 flex justify-center">
          <span class="flex items-center gap-2 rounded-full bg-elevated px-3 py-1 text-xs text-fg-subtle shadow-lg ring-1 ring-line">
            <Spinner size={12} />
            {t`Loading older messages…`}
          </span>
        </p>
      </Show>
      {/* A band of its own across the top: floating, it covered the text of the message under it. */}
      <Show when={unreadAbove() && !state().loadingOlder}>
        <div class="absolute inset-x-0 top-0 z-10 flex justify-center border-b border-line bg-surface py-1">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              const divider = indexOf().get("divider")
              if (divider !== undefined) instance.scrollToIndex(divider, { align: "start" })
            }}
          >
            {t`Jump to new messages`}
          </Button>
        </div>
      </Show>
      <Show when={!stuck() && state().status === "ready"}>
        <div class="absolute end-5 bottom-3">
          <Button
            size="sm"
            variant="secondary"
            icon={ArrowDown}
            class="shadow-lg"
            onClick={jumpToNewest}
          >
            {below() > 0 ? t`${below()} new` : t`Jump to newest`}
          </Button>
        </div>
      </Show>
    </div>
  )
}

/** The line before the first message of a day, in a conversation and in a thread. */
export const DaySeparator = (props: { label: string }) => (
  <div class="flex items-center gap-3 px-5 py-2" role="separator" aria-label={props.label}>
    <span class="h-px flex-1 bg-hairline" />
    <span class="text-xs font-medium text-fg-subtle">{props.label}</span>
    <span class="h-px flex-1 bg-hairline" />
  </div>
)

const OutgoingRow = (props: { item: Outgoing; compact: boolean; name: string }) => (
  <article
    aria-label={t`${props.name}, not sent yet`}
    class={cx("flex gap-3 px-5", props.compact ? "py-0.5" : "pt-2 pb-0.5")}
  >
    <div class="w-8 shrink-0">
      <Show when={!props.compact}>
        <Avatar name={props.name} size="base" class="mt-0.5" />
      </Show>
    </div>
    <div class="min-w-0 flex-1">
      <Show when={!props.compact}>
        <p class="truncate text-sm font-semibold text-fg-strong" aria-hidden="true">
          {props.name}
        </p>
      </Show>
      <div
        dir="auto"
        class={cx("text-sm", props.item.state === "sending" ? "text-fg-subtle" : "text-fg")}
      >
        <RichTextView doc={props.item.body} variant="compact" />
      </div>
      <p class="flex flex-wrap items-center gap-2 text-xs" role="status">
        <Show when={props.item.state === "sending"}>
          <span class="text-fg-subtle">{t`Sending…`}</span>
        </Show>
        <Show when={props.item.state === "queued"}>
          <span class="text-fg-subtle">{t`Waiting for the connection; it sends by itself.`}</span>
        </Show>
        <Show when={props.item.state === "failed"}>
          <span class="font-medium text-danger">{t`Not sent.`}</span>
          <Button size="xs" variant="secondary" onClick={() => retryMessage(props.item.key)}>
            {t`Send again`}
          </Button>
        </Show>
        <Show when={props.item.state !== "sending"}>
          <Button size="xs" variant="ghost" onClick={() => discardMessage(props.item.key)}>
            {t`Discard`}
          </Button>
        </Show>
      </p>
    </div>
  </article>
)
