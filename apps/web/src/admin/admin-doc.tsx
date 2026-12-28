/**
 * A member's personal note (a daily note) as a workspace administrator reads it, from the member's
 * row on the members page: read-only, under a notice that the access is logged. Every open is
 * recorded by the server as `admin.read_private`.
 */
import type { DocId } from "@audit/domain/ids"
import { Banner } from "@audit/kit/banner"
import { EmptyState } from "@audit/kit/empty"
import { Breadcrumbs, PageHeader } from "@audit/kit/page"
import { cx, page } from "@audit/kit/recipes.ts"
import { SkeletonText } from "@audit/kit/skeleton"
import { adminDocQuery } from "@audit/web-core/docs/queries"
import { t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import { useRouter } from "@tanstack/solid-router"
import FileX from "lucide-solid/icons/file-x"
import Users from "lucide-solid/icons/users"
import { Show } from "solid-js"
import { RichTextScopeContext, RichTextView } from "../editor/index.ts"
import { hasScreen } from "../shell/nav.ts"
import { usePageTitle } from "../shell/page-title.ts"
import { useTopBar } from "../shell/top-bar.tsx"

interface Node {
  readonly type?: string
  readonly text?: string
  readonly content?: ReadonlyArray<Node>
}

const plainText = (node: Node): string => node.text ?? (node.content ?? []).map(plainText).join("")

/**
 * The note without a first heading that repeats its title (a daily note's template opens with its
 * date), which the page header already shows.
 */
const withoutTitleHeading = (content: unknown, title: string): unknown => {
  const root = content as Node | null
  const first = root?.content?.[0]
  if (first?.type !== "heading" || plainText(first).trim() !== title.trim()) return content
  return { ...root, content: root!.content!.slice(1) }
}

export const AdminDocPage = (props: { docId: DocId }) => {
  const doc = useQuery(() => adminDocQuery(props.docId))
  const title = () => doc.data?.title || t`Personal note`
  usePageTitle(title)
  const members = hasScreen(useRouter(), "/admin/members")
    ? { label: t`Members`, href: "/admin/members" }
    : undefined
  useTopBar({
    crumbs:
      members === undefined
        ? undefined
        : () => (
            <Breadcrumbs
              label={t`Breadcrumb`}
              type={{ ...members, icon: Users }}
              object={title()}
            />
          ),
    phone: {
      get title() {
        return title()
      },
      back: members,
    },
  })
  return (
    <div class={cx(page.frame, page.form, "flex flex-col gap-6")}>
      <Show
        when={doc.data}
        fallback={
          <Show when={doc.isError} fallback={<SkeletonText lines={6} />}>
            <EmptyState
              page
              icon={FileX}
              title={t`This note can’t be read`}
              description={t`Only a member’s personal notes open here.`}
            />
          </Show>
        }
      >
        {(note) => (
          <>
            <PageHeader title={<span dir="auto">{title()}</span>} />
            <Banner tone="warning">
              {t`You are reading this personal note as an administrator. Access is logged.`}
            </Banner>
            <RichTextScopeContext.Provider
              value={{ docId: note().id, within: null, canResolve: false }}
            >
              <RichTextView doc={withoutTitleHeading(note().content, note().title)} />
            </RichTextScopeContext.Provider>
          </>
        )}
      </Show>
    </div>
  )
}
