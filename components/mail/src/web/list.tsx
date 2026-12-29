/**
 * The message list: conversations or messages, virtual for thousands of rows, with a checkbox, a
 * star and one focusable row at a time (the arrows and `j`/`k` move it). Rows have a fixed height
 * per density, so nothing is measured: a row sits at its index times that height. Rows are drawn
 * by index and keep their elements when a page of rows arrives, so a new page draws only rows that
 * come into view; each row reads only whether it is the open, the focusable or a chosen one.
 */
import { createVirtualRows } from "@audit/kit/virtualizer.ts"
import { createEffect, createMemo, createSelector, For, type JSX, on, Show } from "solid-js"
import type { ListRow } from "./api.ts"
import { useMail } from "./app.tsx"
import { listDate, nameOf } from "./format.ts"
import { ROW_HEIGHTS } from "./model.ts"

export interface ListProps {
  readonly label: string
  readonly rows: ReadonlyArray<ListRow>
  readonly selected: ReadonlySet<string>
  readonly openKey: string | null
  readonly activeIndex: number
  readonly compact: boolean
  /** Sent and Drafts show who a message went to. */
  readonly showRecipients: boolean
  readonly onCheck: (row: ListRow, index: number, range: boolean) => void
  readonly onOpen: (row: ListRow, index: number) => void
  readonly onFocusRow: (index: number) => void
  readonly onStar: (row: ListRow) => void
  /** Near the end of what is loaded: the next page, if any. */
  readonly onEnd: () => void
  /** Called with the list's scroller, to bring a row into view. */
  readonly onReady: (reveal: (index: number) => void) => void
  readonly footer?: JSX.Element
}

// Lucide's star and paperclip as plain markup: a row clones them, no icon component runs for it.
const STAR =
  "M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.12 2.12 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.12 2.12 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.12 2.12 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.12 2.12 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.12 2.12 0 0 0 1.597-1.16z"

/** The same indexes in the same order: the rows in view did not change. */
const sameIndexes = (a: ReadonlyArray<number>, b: ReadonlyArray<number>) =>
  a.length === b.length && a.every((index, at) => index === b[at])

export const MessageList = (props: ListProps) => {
  const { context, t } = useMail()
  let scroller: HTMLDivElement | undefined
  const height = () => (props.compact ? ROW_HEIGHTS.compact : ROW_HEIGHTS.comfortable)
  const virtual = createVirtualRows<HTMLDivElement>({
    get count() {
      return props.rows.length
    },
    getScrollElement: () => scroller ?? null,
    estimateSize: () => height(),
    overscan: 8,
  })
  const shown = createMemo(() => virtual.rows().map((item) => item.index), [], {
    equals: sameIndexes,
  })
  const isOpen = createSelector(() => props.openKey)
  const isActive = createSelector(() => props.activeIndex)
  const isChecked = createSelector(
    () => props.selected,
    (key: string, selected) => selected.has(key),
  )
  const selecting = createMemo(() => props.selected.size > 0)
  createEffect(on(height, () => virtual.instance.measure(), { defer: true }))
  createEffect(() => {
    const last = shown().at(-1)
    if (last !== undefined && last >= props.rows.length - 20) props.onEnd()
  })
  props.onReady((index) => virtual.instance.scrollToIndex(index, { align: "auto" }))
  const now = new Date()

  const Row = (row: { readonly index: number }) => {
    const current = () => props.rows[row.index]
    return (
      <Show when={current()}>
        {(entry) => {
          const message = () => entry().message
          const thread = () => entry().thread
          const unread = () => {
            const conversation = thread()
            return conversation === null ? !message().seen : conversation.unreadCount > 0
          }
          const flagged = () => thread()?.flagged ?? message().flagged
          const people = () => {
            const conversation = thread()
            if (props.showRecipients)
              return t("toNames", {
                names: message().to.map(nameOf).join(", ") || t("noRecipients"),
              })
            return conversation !== null && conversation.participants.length > 1
              ? conversation.participants.map(nameOf).join(", ")
              : nameOf(message().from)
          }
          const subject = () =>
            message().subject.trim() === "" ? t("noSubject") : message().subject
          const count = () => {
            const conversation = thread()
            return conversation !== null && conversation.messageCount > 1
              ? conversation.messageCount
              : null
          }
          const checked = () => isChecked(entry().key)
          const open = () => isOpen(entry().key)
          return (
            <li
              class="mail-row"
              data-unread={unread() || undefined}
              data-open={open() || undefined}
              data-checked={checked() || undefined}
              aria-setsize={props.rows.length}
              aria-posinset={row.index + 1}
              style={{ transform: `translateY(${row.index * height()}px)` }}
            >
              {/* A native box: thousands of rows scroll by, and Shift picks a range. */}
              <label class="mail-row-check">
                {/* oxlint-disable-next-line jsx-a11y/control-has-associated-label -- named by aria-label */}
                <input
                  type="checkbox"
                  aria-label={t("selectRow", { name: people(), subject: subject() })}
                  checked={checked()}
                  onClick={(event) => props.onCheck(entry(), row.index, event.shiftKey)}
                />
              </label>
              {/* oxlint-disable-next-line jsx-a11y/control-has-associated-label -- its text is the row's */}
              <button
                type="button"
                class="mail-row-open"
                data-row-index={row.index}
                tabIndex={isActive(row.index) ? 0 : -1}
                aria-current={open() ? "true" : undefined}
                onClick={() => props.onOpen(entry(), row.index)}
                onFocus={() => props.onFocusRow(row.index)}
              >
                <span class="mail-row-top">
                  <Show when={unread()}>
                    <span class="mail-dot" aria-hidden="true" />
                  </Show>
                  <span class="mail-row-people" dir="auto">
                    {people()}
                  </span>
                  <Show when={count()}>
                    {(value) => (
                      <span class="mail-row-count">
                        <span aria-hidden="true">{value()}</span>
                        <span class="mail-sr">{t("messagesInThread", { count: value() })}</span>
                      </span>
                    )}
                  </Show>
                  <span class="mail-row-meta">
                    <Show when={flagged()}>
                      <svg
                        class="mail-row-flag"
                        width="12"
                        height="12"
                        viewBox="0 0 24 24"
                        fill="currentColor"
                        stroke="currentColor"
                        stroke-width="2"
                        stroke-linejoin="round"
                        aria-hidden="true"
                      >
                        <path d={STAR} />
                      </svg>
                    </Show>
                    <Show when={message().hasAttachments}>
                      <svg
                        width="14"
                        height="14"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="2"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                        aria-hidden="true"
                      >
                        <path d="m16 6-8.414 8.586a2 2 0 0 0 2.829 2.829l8.414-8.586a4 4 0 1 0-5.657-5.657l-8.379 8.551a6 6 0 1 0 8.485 8.485l8.379-8.551" />
                      </svg>
                      <span class="mail-sr">{t("hasAttachments")}</span>
                    </Show>
                    <time dateTime={message().receivedAt}>
                      {listDate(message().receivedAt, context.locale, context.timeZone, now)}
                    </time>
                  </span>
                </span>
                <Show
                  when={!props.compact}
                  fallback={
                    <span class="mail-row-line">
                      <span class="mail-row-subject" dir="auto">
                        {subject()}
                      </span>
                      <span class="mail-row-snippet" dir="auto">
                        {" — "}
                        {message().snippet}
                      </span>
                    </span>
                  }
                >
                  <span class="mail-row-subject mail-row-line" dir="auto">
                    {subject()}
                  </span>
                  <span class="mail-row-snippet mail-row-line" dir="auto">
                    {message().snippet}
                  </span>
                </Show>
                <Show when={unread()}>
                  <span class="mail-sr">{t("unread")}</span>
                </Show>
                <Show when={flagged()}>
                  <span class="mail-sr">{t("starred")}</span>
                </Show>
              </button>
              {/* Over the end of the row, shown under the pointer or focus: the text keeps the room. */}
              <button
                type="button"
                class="mail-row-star"
                tabIndex={-1}
                aria-pressed={flagged()}
                aria-label={t("star")}
                onClick={() => props.onStar(entry())}
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill={flagged() ? "currentColor" : "none"}
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <path d={STAR} />
                </svg>
              </button>
            </li>
          )
        }}
      </Show>
    )
  }

  return (
    <div ref={(node) => (scroller = node)} class="mail-list-scroll" data-mail-list>
      <ul
        aria-label={props.label}
        class="mail-list"
        data-density={props.compact ? "compact" : "comfortable"}
        data-selecting={selecting() || undefined}
        style={{ height: `${virtual.total()}px`, "--mail-row": `${height()}px` }}
      >
        {/* By index, in order: the page's order is the list's, for a screen reader too. */}
        <For each={shown()}>{(index) => <Row index={index} />}</For>
      </ul>
      {props.footer}
    </div>
  )
}
