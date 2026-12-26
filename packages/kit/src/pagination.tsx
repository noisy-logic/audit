import { Pagination as Base } from "@kobalte/core/pagination"
import ChevronLeft from "lucide-solid/icons/chevron-left"
import ChevronRight from "lucide-solid/icons/chevron-right"
import { cx, iconButton } from "./recipes.ts"
import { useStrings } from "./strings.tsx"

export type PaginationProps = {
  page: number
  pageCount: number
  onPageChange: (page: number) => void
  /** Items on this page and in total, for "Showing N of M". */
  shown?: number
  total?: number
  class?: string
}

const pageButton = cx(
  iconButton("ghost", "sm"),
  "w-auto min-w-6.5 px-1.5 text-xs tabular-nums aria-[current=page]:bg-tint aria-[current=page]:font-semibold aria-[current=page]:text-fg-strong",
)

/** Pages of a table: previous, numbered pages with ellipses, next; "Showing N of M" on the left. */
export const Pagination = (props: PaginationProps) => {
  const strings = useStrings()
  return (
    <div class={cx("flex flex-wrap items-center justify-between gap-2", props.class)}>
      <p class="text-xs text-fg-subtle tabular-nums">
        {props.shown !== undefined && props.total !== undefined
          ? strings.showing(props.shown, props.total)
          : ""}
      </p>
      <Base
        page={props.page}
        count={props.pageCount}
        onPageChange={props.onPageChange}
        siblingCount={1}
        aria-label={strings.pagination}
        // Kobalte renders the list itself, as the nav's only child.
        class="[&>ul]:flex [&>ul]:flex-wrap [&>ul]:items-center [&>ul]:justify-end [&>ul]:gap-0.5"
        itemComponent={(item) => (
          <Base.Item page={item.page} class={pageButton} aria-label={strings.page(item.page)}>
            {item.page}
          </Base.Item>
        )}
        ellipsisComponent={() => (
          <Base.Ellipsis class="px-1 text-xs text-fg-subtle">…</Base.Ellipsis>
        )}
      >
        <Base.Previous class={iconButton("ghost", "sm")} aria-label={strings.previousPage}>
          <ChevronLeft size={14} aria-hidden="true" />
        </Base.Previous>
        <Base.Items />
        <Base.Next class={iconButton("ghost", "sm")} aria-label={strings.nextPage}>
          <ChevronRight size={14} aria-hidden="true" />
        </Base.Next>
      </Base>
    </div>
  )
}
