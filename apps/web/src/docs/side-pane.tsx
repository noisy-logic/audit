/**
 * The workspace's right side pane, following the active pane's doc: its outline, what links to
 * it (and mentions it without a link), what it links to, and its comments. Views features add
 * (`registerDocsSideViews`) get a tab and a place named by their id, which they fill.
 */
import type { DocId, EntityId } from "@audit/domain/ids"
import { Button, type Icon } from "@audit/kit/button"
import { Tabs, type TabItem } from "@audit/kit/tabs"
import { cx } from "@audit/kit/recipes.ts"
import { SkeletonText } from "@audit/kit/skeleton"
import { callApi } from "@audit/web-core/api"
import { backlinksQuery, docQuery } from "@audit/web-core/docs/queries"
import { docsSideView, rightViews } from "@audit/web-core/docs/workspace-layout"
import { backlinkHref, docHref } from "@audit/web-core/entity-links"
import { queryOptions } from "@audit/web-core/query"
import { plural, t } from "@lingui/core/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/solid-query"
import type { Editor } from "@tiptap/core"
import ArrowUpRight from "lucide-solid/icons/arrow-up-right"
import FileClock from "lucide-solid/icons/file-clock"
import Link from "lucide-solid/icons/link"
import ListTree from "lucide-solid/icons/list-tree"
import MessageSquare from "lucide-solid/icons/message-square"
import { createMemo, For, Show, Suspense, type Accessor, type JSX } from "solid-js"
import { ComponentSideView } from "../components/places.tsx"
import { fromStore } from "../lib/reactive.ts"
import { navIcon } from "../shell/nav.ts"
import { CommentsView } from "./comments/comments-view.tsx"
import { HistoryView } from "./history/history-view.tsx"

export interface SidePaneProps {
  readonly docId: Accessor<DocId | undefined>
  readonly projectSlug: string | null
  /** The active pane's editor while it edits; the outline moves its caret to a heading. */
  readonly editor: Accessor<Editor | undefined>
  /** The element holding the active pane's text, edited or read. */
  readonly surface: Accessor<HTMLElement | undefined>
  /** Changes whenever the active pane's text did. */
  readonly revision: Accessor<number>
  readonly view: Accessor<string>
  readonly onView: (view: string) => void
  /** A comment to show and focus (`?comment=`); `onCommentShown` once it is. */
  readonly comment: Accessor<string | undefined>
  readonly onCommentShown: () => void
}

const unlinkedQuery = (docId: DocId) =>
  queryOptions({
    queryKey: ["doc", docId, "unlinked"] as const,
    queryFn: () => callApi((api) => api.docs.unlinkedMentions({ params: { docId } })),
    staleTime: 30_000,
  })

interface Heading {
  readonly level: number
  readonly text: string
  readonly element: HTMLElement
}

/** The text's own headings, those of embedded docs left out. */
const headingsOf = (surface: HTMLElement): ReadonlyArray<Heading> =>
  [...surface.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6")]
    .filter((element) => element.closest("[data-embed]") === null)
    .map((element) => ({
      level: Number(element.tagName.slice(1)),
      text: element.textContent?.trim() ?? "",
      element,
    }))

const Empty = (props: { children: JSX.Element }) => (
  <p class="px-1 py-2 text-sm text-fg-subtle">{props.children}</p>
)

const sectionTitle = "px-1 pt-3 pb-1 text-xs font-semibold text-fg-subtle"
const entry =
  "flex w-full min-w-0 flex-col items-start gap-0.5 rounded-md px-2 py-1.5 text-start text-sm text-fg hover:bg-tint focus-inset outline-none pointer-coarse:min-h-11"

const Outline = (props: SidePaneProps) => {
  const headings = createMemo((): ReadonlyArray<Heading> => {
    props.revision()
    const surface = props.surface()
    return surface === undefined ? [] : headingsOf(surface)
  })
  const top = () => Math.min(...headings().map((heading) => heading.level))
  return (
    <nav aria-label={t`Outline`} class="flex flex-col py-1">
      <Show
        when={headings().length > 0}
        fallback={<Empty>{t`Headings of this document show here.`}</Empty>}
      >
        <For each={headings()}>
          {(heading) => (
            <button
              type="button"
              class={cx(entry, "truncate")}
              style={{ "padding-inline-start": `${8 + (heading.level - top()) * 12}px` }}
              onClick={() => {
                heading.element.scrollIntoView({ block: "start" })
                const editor = props.editor()
                if (editor?.isEditable === true && editor.view.dom.contains(heading.element))
                  editor.commands.setTextSelection(editor.view.posAtDOM(heading.element, 0))
              }}
            >
              <span class="w-full truncate">
                {heading.text === "" ? t`Untitled heading` : heading.text}
              </span>
            </button>
          )}
        </For>
      </Show>
    </nav>
  )
}

/** The snippet with the name it mentions marked. */
const Snippet = (props: { readonly snippet: string; readonly text: string }) => {
  const at = () => props.snippet.indexOf(props.text)
  return (
    <Show when={at() !== -1} fallback={props.snippet}>
      {props.snippet.slice(0, at())}
      <mark class="rounded-sm bg-tint text-fg">{props.text}</mark>
      {props.snippet.slice(at() + props.text.length)}
    </Show>
  )
}

const Backlinks = (props: { docId: DocId }) => {
  const links = useQuery(() => backlinksQuery(props.docId as EntityId))
  const unlinked = useQuery(() => unlinkedQuery(props.docId))
  const queryClient = useQueryClient()
  // One click turns the source's first mention into a `[[wikilink]]`; both lists follow.
  const link = useMutation(() => ({
    mutationFn: (sourceId: DocId) =>
      callApi((api) =>
        api.docs.linkMention({ params: { docId: props.docId }, payload: { sourceId } }),
      ),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: unlinkedQuery(props.docId).queryKey })
      void queryClient.invalidateQueries({
        queryKey: backlinksQuery(props.docId as EntityId).queryKey,
      })
    },
  }))
  return (
    <div class="flex flex-col">
      <section aria-label={t`Linked mentions`}>
        <h3 class={sectionTitle}>{t`Linked mentions`}</h3>
        <Show when={links.isSuccess} fallback={<Empty>{t`Loading…`}</Empty>}>
          <Show
            when={(links.data ?? []).some((group) => group.items.length > 0)}
            fallback={<Empty>{t`Nothing links here yet.`}</Empty>}
          >
            <ul>
              <For each={(links.data ?? []).flatMap((group) => group.items)}>
                {(link) => {
                  const href = backlinkHref(link)
                  return (
                    <li>
                      <Show
                        when={href}
                        fallback={
                          <div class={entry}>
                            <span class="w-full truncate font-medium">{link.sourceTitle}</span>
                          </div>
                        }
                      >
                        {(path) => (
                          <a href={path()} class={entry}>
                            <span class="w-full truncate font-medium">{link.sourceTitle}</span>
                            <span class="line-clamp-2 text-xs text-fg-subtle">{link.snippet}</span>
                          </a>
                        )}
                      </Show>
                    </li>
                  )
                }}
              </For>
            </ul>
          </Show>
        </Show>
      </section>
      <section aria-label={t`Unlinked mentions`}>
        <h3 class={sectionTitle}>{t`Unlinked mentions`}</h3>
        <Show when={unlinked.isSuccess} fallback={<Empty>{t`Loading…`}</Empty>}>
          <Show
            when={(unlinked.data ?? []).length > 0}
            fallback={<Empty>{t`No unlinked mentions.`}</Empty>}
          >
            <ul>
              <For each={unlinked.data}>
                {(mention) => (
                  <li class="flex items-start gap-1">
                    <div class={cx(entry, "min-w-0 flex-1")}>
                      <a
                        href={docHref(mention.sourceId, mention.projectSlug)}
                        class="w-full truncate font-medium hover:underline"
                      >
                        {mention.sourceTitle}
                      </a>
                      <span class="line-clamp-2 text-xs text-fg-subtle">
                        <Snippet snippet={mention.snippet} text={mention.text} />
                      </span>
                      <span class="text-xs text-fg-subtle">
                        {plural(mention.count, { one: "# mention", other: "# mentions" })}
                      </span>
                    </div>
                    <Show when={mention.canLink}>
                      <Button
                        size="sm"
                        variant="ghost"
                        class="mt-1 shrink-0"
                        disabled={link.isPending}
                        aria-label={t`Link the mention in ${mention.sourceTitle}`}
                        onClick={() => link.mutate(mention.sourceId)}
                      >
                        {t`Link`}
                      </Button>
                    </Show>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </Show>
      </section>
    </div>
  )
}

/** What the text links to, read from its chips as drawn (restricted ones stay unnamed). */
const LinksOut = (props: SidePaneProps) => {
  const links = createMemo((): ReadonlyArray<{ href: string | null; label: string }> => {
    props.revision()
    const surface = props.surface()
    if (surface === undefined) return []
    const seen = new Set<string>()
    const out: Array<{ href: string | null; label: string }> = []
    for (const chip of surface.querySelectorAll<HTMLElement>("[data-link-chip]")) {
      const href = chip.getAttribute("href")
      const label = chip.textContent?.trim() ?? ""
      const key = href ?? `text:${label}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ href, label })
    }
    return out
  })
  return (
    <Show when={links().length > 0} fallback={<Empty>{t`This document links nowhere yet.`}</Empty>}>
      <ul class="flex flex-col py-1">
        <For each={links()}>
          {(link) => (
            <li>
              <Show
                when={link.href}
                fallback={
                  <div class={cx(entry, "text-fg-subtle")}>
                    <span class="w-full truncate">{link.label}</span>
                  </div>
                }
              >
                {(href) => (
                  <a href={href()} class={entry}>
                    <span class="w-full truncate">{link.label}</span>
                  </a>
                )}
              </Show>
            </li>
          )}
        </For>
      </ul>
    </Show>
  )
}

/** The labels of the core's views; features name theirs. */
const viewLabel = (view: string): string => {
  switch (view) {
    case "outline":
      return t`Outline`
    case "backlinks":
      return t`Backlinks`
    case "outgoing":
      return t`Links`
    case "comments":
      return t`Comments`
    case "versions":
      return t`History`
    default:
      return docsSideView(view)?.label() ?? view
  }
}

/** The views this interface draws: the core's it has, then every feature's. */
const SHOWN: Readonly<Record<string, Icon>> = {
  outline: ListTree,
  backlinks: Link,
  outgoing: ArrowUpRight,
  comments: MessageSquare,
  versions: FileClock,
}

/** A view's icon: the core's own, or the one its feature names. */
const viewIcon = (view: string): Icon | undefined => {
  const own = SHOWN[view]
  if (own !== undefined) return own
  const named = docsSideView(view)?.icon
  return named === undefined ? undefined : navIcon(named)
}

export const SidePane = (props: SidePaneProps) => {
  const views = fromStore(rightViews)
  const shown = () =>
    views().filter((view) => SHOWN[view] !== undefined || docsSideView(view) !== undefined)
  const value = () => (shown().includes(props.view()) ? props.view() : "outline")
  const content = (view: string, docId: DocId, projectId: () => string | null): JSX.Element => {
    switch (view) {
      case "outline":
        return <Outline {...props} />
      case "backlinks":
        return <Backlinks docId={docId} />
      case "outgoing":
        return <LinksOut {...props} />
      case "comments":
        return (
          <CommentsView
            docId={docId}
            editor={props.editor}
            revision={props.revision}
            comment={props.comment}
            onCommentShown={props.onCommentShown}
          />
        )
      case "versions":
        return <HistoryView docId={docId} />
      default:
        return <ComponentSideView view={view} docId={docId} projectId={projectId()} />
    }
  }
  return (
    <Show
      when={props.docId()}
      keyed
      fallback={<Empty>{t`Open a document to see its outline and links.`}</Empty>}
    >
      {(docId) => {
        // A doc this person cannot open has nothing to list: its views would only fail.
        const doc = useQuery(() => docQuery(docId))
        return (
          <Show
            when={!doc.isError}
            fallback={<Empty>{t`Open a document to see its outline and links.`}</Empty>}
          >
            <div class="flex h-full min-h-0 flex-col px-2">
              {/* Icons, as in Obsidian's side panes: five labels do not fit its width. */}
              <Tabs
                label={t`Side pane`}
                iconsOnly
                value={value()}
                onChange={props.onView}
                items={shown().map((view): TabItem => ({
                  value: view,
                  label: viewLabel(view),
                  icon: viewIcon(view),
                }))}
              />
              <h2 class="px-1 pt-3 text-sm font-medium text-fg">{viewLabel(value())}</h2>
              {/* Only the chosen view is drawn, so the others ask the server nothing. */}
              <div
                role="tabpanel"
                aria-label={viewLabel(value())}
                class="min-h-0 flex-1 overflow-y-auto"
              >
                {/* A view's first answers wait here, not in a boundary that holds the documents. */}
                <Suspense fallback={<SkeletonText lines={4} class="px-1 pt-3" />}>
                  <Show when={value()} keyed>
                    {(view) => content(view, docId, () => doc.data?.projectId ?? null)}
                  </Show>
                </Suspense>
              </div>
            </div>
          </Show>
        )
      }}
    </Show>
  )
}
