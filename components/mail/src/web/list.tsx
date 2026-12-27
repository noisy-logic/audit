/**
 * The message list: conversations or messages, virtual for thousands of rows, with a checkbox, a
 * star and one focusable row at a time (the arrows and `j`/`k` move it). Rows have a fixed height
 * per density, so scrolling never measures.
 */
import { createVirtualRows } from "@audit/kit/virtualizer.ts"
import { Paperclip, Star } from "lucide-solid"
import { createEffect, createSelector, For, type JSX, on, Show } from "solid-js"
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
    getItemKey: (index: number) => props.rows[index]?.key ?? index,
    overscan: 10,
  })
  // Each row reads only whether it is the open, the focusable or a chosen one.
  const isOpen = createSelector(() => props.openKey)
  const isActive = createSelector(() => props.activeIndex)
  createEffect(on(height, () => virtual.instance.measure(), { defer: true }))
  createEffect(() => {
    const rows = virtual.rows()
    const last = rows.at(-1)
    if (last !== undefined && last.index >= props.rows.length - 20) props.onEnd()
  })
  props.onReady((index) => virtual.instance.scrollToIndex(index, { align: "auto" }))
  const now = new Date()
  return (
    <div ref={(node) => (scroller = node)} class="mail-list-scroll" data-mail-list>
      <ul
        aria-label={props.label}
        class="mail-list"
        data-density={props.compact ? "compact" : "comfortable"}
        style={{ height: `${virtual.total()}px` }}
      >
        <For each={virtual.rows()}>
          {(item) => {
            const row = () => props.rows[item.index]
            return (
              <Show when={row()}>
                {(current) => {
                  const message = () => current().message
                  const thread = () => current().thread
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
                  const checked = () => props.selected.has(current().key)
                  return (
                    <li
                      class="mail-row"
                      data-unread={unread() || undefined}
                      data-open={isOpen(current().key) || undefined}
                      data-checked={checked() || undefined}
                      aria-setsize={props.rows.length}
                      aria-posinset={item.index + 1}
                      style={{
                        height: `${height()}px`,
                        transform: `translateY(${item.start}px)`,
                      }}
                    >
                      {/* A native box: thousands of rows scroll by, and Shift picks a range. */}
                      <label class="mail-row-check">
                        {/* oxlint-disable-next-line jsx-a11y/control-has-associated-label -- named by aria-label */}
                        <input
                          type="checkbox"
                          aria-label={t("selectRow", { name: people(), subject: subject() })}
                          checked={checked()}
                          onClick={(event) => props.onCheck(current(), item.index, event.shiftKey)}
                        />
                      </label>
                      {/* oxlint-disable-next-line jsx-a11y/control-has-associated-label -- its text is the row's */}
                      <button
                        type="button"
                        class="mail-row-open"
                        data-row-index={item.index}
                        tabIndex={isActive(item.index) ? 0 : -1}
                        aria-current={isOpen(current().key) ? "true" : undefined}
                        onClick={() => props.onOpen(current(), item.index)}
                        onFocus={() => props.onFocusRow(item.index)}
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
                                <span class="mail-sr">
                                  {t("messagesInThread", { count: value() })}
                                </span>
                              </span>
                            )}
                          </Show>
                          <span class="mail-row-meta">
                            <Show when={message().hasAttachments}>
                              <Paperclip size={14} aria-hidden="true" />
                              <span class="mail-sr">{t("hasAttachments")}</span>
                            </Show>
                            <time dateTime={message().receivedAt}>
                              {listDate(
                                message().receivedAt,
                                context.locale,
                                context.timeZone,
                                now,
                              )}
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
                      <button
                        type="button"
                        class="mail-row-star"
                        tabIndex={-1}
                        aria-pressed={flagged()}
                        aria-label={t("star")}
                        data-on={flagged() || undefined}
                        onClick={() => props.onStar(current())}
                      >
                        <Star
                          size={16}
                          aria-hidden="true"
                          fill={flagged() ? "currentColor" : "none"}
                        />
                      </button>
                    </li>
                  )
                }}
              </Show>
            )
          }}
        </For>
      </ul>
      {props.footer}
    </div>
  )
}
