/** The message list: conversations or messages, virtual, with selection and keyboard focus. */
import { useHost } from "@audit/component-sdk/web"
import { Button } from "@audit/ui/button.tsx"
import { Checkbox } from "@audit/ui/checkbox.tsx"
import { Spinner } from "@audit/ui/spinner.tsx"
import { ArrowUp, Paperclip, Star } from "lucide-react"
import { memo, type ReactNode, type Ref } from "react"
import type { ListRow } from "./api.ts"
import { listDate, nameOf } from "./format.ts"
import { useT } from "./i18n.ts"
import { VirtualList, type VirtualListHandle } from "./virtual-list.tsx"

export const ROW_HEIGHTS = { comfortable: 76, compact: 48 } as const

interface RowProps {
  readonly row: ListRow
  readonly index: number
  readonly checked: boolean
  readonly open: boolean
  readonly focusable: boolean
  readonly compact: boolean
  readonly showRecipients: boolean
  readonly onCheck: (row: ListRow, index: number, range: boolean) => void
  readonly onOpen: (row: ListRow, index: number) => void
  readonly onFocusRow: (index: number) => void
  readonly onStar: (row: ListRow) => void
}

const Row = memo(function Row({
  row,
  index,
  checked,
  open,
  focusable,
  compact,
  showRecipients,
  onCheck,
  onOpen,
  onFocusRow,
  onStar,
}: RowProps) {
  const host = useHost()
  const { t, locale } = useT()
  const { message, thread } = row
  const unread = thread === null ? !message.seen : thread.unreadCount > 0
  const flagged = thread === null ? message.flagged : thread.flagged
  const people = showRecipients
    ? t("toNames", { names: message.to.map(nameOf).join(", ") || t("noRecipients") })
    : thread !== null && thread.participants.length > 1
      ? thread.participants.map(nameOf).join(", ")
      : nameOf(message.from)
  const subject = message.subject.trim() === "" ? t("noSubject") : message.subject
  const date = listDate(message.receivedAt, locale, host.timezone)
  const count = thread !== null && thread.messageCount > 1 ? thread.messageCount : null
  return (
    <div
      data-checked={checked || undefined}
      data-open={open || undefined}
      className="x:group x:flex x:h-full x:items-stretch x:border-b x:border-hairline x:bg-surface x:data-checked:bg-accent/8 x:data-checked:shadow-[inset_3px_0_0_var(--accent)] x:data-open:bg-tint x:data-open:shadow-[inset_3px_0_0_var(--fg-strong)]"
    >
      <div className="x:flex x:w-10 x:shrink-0 x:items-center x:justify-center x:max-md:w-11">
        <Checkbox
          checked={checked}
          onCheckedChange={(_value, details) =>
            onCheck(row, index, (details.event as MouseEvent | undefined)?.shiftKey === true)
          }
          aria-label={t("selectRow", { name: people, subject })}
        />
      </div>
      <button
        type="button"
        data-row-index={index}
        tabIndex={focusable ? 0 : -1}
        aria-current={open ? "true" : undefined}
        onClick={() => onOpen(row, index)}
        onFocus={() => onFocusRow(index)}
        className={`x:flex x:min-w-0 x:flex-1 x:cursor-pointer x:flex-col x:justify-center x:gap-0.5 x:py-2 x:pe-1 x:text-start x:outline-none x:focus-visible:outline-2 x:focus-visible:-outline-offset-2 x:focus-visible:outline-focus ${unread ? "x:text-fg-strong" : "x:text-fg"}`}
      >
        <span className="x:flex x:min-w-0 x:items-center x:gap-2">
          {unread && (
            <span aria-hidden="true" className="x:size-2 x:shrink-0 x:rounded-full x:bg-accent" />
          )}
          <span className={`x:min-w-0 x:truncate ${unread ? "x:font-semibold" : ""}`}>
            {people}
          </span>
          {count !== null && (
            <span className="x:shrink-0 x:text-xs x:text-fg-muted">
              <span aria-hidden="true">{count}</span>
              <span className="x:sr-only">{t("messagesInThread", { count })}</span>
            </span>
          )}
          <span className="x:ms-auto x:flex x:shrink-0 x:items-center x:gap-1 x:text-xs x:text-fg-muted">
            {message.hasAttachments && (
              <>
                <Paperclip aria-hidden="true" className="x:size-3.5" />
                <span className="x:sr-only">{t("hasAttachments")}</span>
              </>
            )}
            <time dateTime={message.receivedAt}>{date}</time>
          </span>
        </span>
        {compact ? (
          <span className="x:min-w-0 x:truncate x:text-sm">
            <span className={unread ? "x:font-medium" : ""}>{subject}</span>
            <span className="x:text-fg-muted"> — {message.snippet}</span>
          </span>
        ) : (
          <>
            <span className={`x:min-w-0 x:truncate x:text-sm ${unread ? "x:font-medium" : ""}`}>
              {subject}
            </span>
            <span className="x:min-w-0 x:truncate x:text-sm x:text-fg-muted">
              {message.snippet}
            </span>
          </>
        )}
        {unread && <span className="x:sr-only">{t("unread")}</span>}
        {flagged && <span className="x:sr-only">{t("starred")}</span>}
      </button>
      <div className="x:flex x:w-10 x:shrink-0 x:items-center x:justify-center x:max-md:w-11">
        <button
          type="button"
          tabIndex={-1}
          aria-pressed={flagged}
          aria-label={t("star")}
          onClick={() => onStar(row)}
          className={`x:flex x:size-8 x:cursor-pointer x:items-center x:justify-center x:rounded-md x:hover:bg-tint x:max-md:size-11 ${flagged ? "x:text-warning" : "x:text-fg-muted x:opacity-60 x:group-hover:opacity-100"}`}
        >
          <Star aria-hidden="true" className="x:size-4" fill={flagged ? "currentColor" : "none"} />
        </button>
      </div>
    </div>
  )
})

export interface ListPaneProps {
  readonly label: string
  readonly rows: ReadonlyArray<ListRow>
  readonly selected: ReadonlySet<string>
  readonly openKey: string | null
  readonly activeIndex: number
  readonly compact: boolean
  readonly showRecipients: boolean
  readonly loadingMore: boolean
  readonly arrivedAbove: number
  readonly onArrivedAbove: (count: number) => void
  readonly onCheck: (row: ListRow, index: number, range: boolean) => void
  readonly onOpen: (row: ListRow, index: number) => void
  readonly onFocusRow: (index: number) => void
  readonly onStar: (row: ListRow) => void
  readonly onEnd: () => void
  /** Scrolls to the newest rows and forgets the arrivals above. */
  readonly onJumpToTop: () => void
  readonly footer?: ReactNode
  readonly listRef: Ref<VirtualListHandle>
}

export function ListPane({ listRef, ...props }: ListPaneProps) {
  const { t } = useT()
  const rowHeight = props.compact ? ROW_HEIGHTS.compact : ROW_HEIGHTS.comfortable
  return (
    <div className="x:relative x:flex x:min-h-0 x:flex-1 x:flex-col">
      {props.arrivedAbove > 0 && (
        <div className="x:pointer-events-none x:absolute x:inset-x-0 x:top-2 x:z-10 x:flex x:justify-center">
          <Button
            size="sm"
            className="x:pointer-events-auto x:shadow-popup"
            onClick={props.onJumpToTop}
          >
            <ArrowUp aria-hidden="true" />
            {t("newAbove", { count: props.arrivedAbove })}
          </Button>
        </div>
      )}
      <VirtualList
        ref={listRef}
        items={props.rows}
        keyOf={(row) => row.key}
        rowHeight={rowHeight}
        label={props.label}
        onEnd={props.onEnd}
        onArrivedAbove={(count) => props.onArrivedAbove(props.arrivedAbove + count)}
        renderRow={(row, index) => (
          <Row
            row={row}
            index={index}
            checked={props.selected.has(row.key)}
            open={props.openKey === row.key}
            focusable={index === props.activeIndex}
            compact={props.compact}
            showRecipients={props.showRecipients}
            onCheck={props.onCheck}
            onOpen={props.onOpen}
            onFocusRow={props.onFocusRow}
            onStar={props.onStar}
          />
        )}
        footer={
          <>
            {props.loadingMore && (
              <output className="x:m-0 x:flex x:items-center x:justify-center x:gap-2 x:p-3 x:text-sm x:text-fg-muted">
                <Spinner aria-hidden="true" />
                {t("loadingMore")}
              </output>
            )}
            {props.footer}
          </>
        }
      />
    </div>
  )
}
