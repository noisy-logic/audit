import { useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react"
import { useLingui } from "@lingui/react/macro"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import {
  ArrowDownWideNarrow,
  ArrowUpRight,
  Bookmark as BookmarkIcon,
  ChevronsDownUp,
  ChevronsUpDown,
  Crosshair,
  FileText,
  Folder,
  GitFork,
  Hash,
  History,
  Link2,
  ListTree,
  MessageSquare,
  Search,
  SlidersHorizontal,
  Waypoints,
  X,
} from "lucide-react"
import type { Editor } from "@tiptap/core"
import type { DocNode } from "@audit/domain/docs/schema"
import type { DocId, ProjectId } from "@audit/domain/ids"
import { Button } from "@audit/ui/button.tsx"
import { Input } from "@audit/ui/input.tsx"
import {
  Menu,
  MenuContent,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "@audit/ui/menu.tsx"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@audit/ui/tabs.tsx"
import { Toolbar } from "@audit/ui/toolbar.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "@audit/ui/tooltip.tsx"
import { EmptyState, ErrorMessage, LoadingRows } from "../feedback.tsx"
import { useScrollFade } from "../use-scroll-fade.ts"
import { docHref } from "@audit/web-core/entity-links"
import { docSwitchQuery, searchResultsQuery, snippetParts } from "@audit/web-core/search"
import { matchesDocSearch, parseDocSearch } from "@audit/web-core/docs/search-query"
import { TagChip } from "../tags/tag-chip.tsx"
import { TagTree } from "../tags/tags-pane.tsx"
import { LocalGraphPane } from "../graph/local-graph-pane.tsx"
import { CommentsPanel, type PendingAnchor } from "./comments-panel.tsx"
import { VersionsPanel } from "./versions-panel.tsx"
import { OutlinePane, useEditorDoc } from "./outline-pane.tsx"
import { LinksPane } from "./links-pane.tsx"
import { PropertiesPanel } from "./properties-panel.tsx"
import { TypedProperties } from "./typed-properties.tsx"
import { commentsQuery, docQuery } from "@audit/web-core/docs/queries"
import { tagsOfDoc } from "@audit/web-core/docs/stats"
import type { Bookmark, LeftView, RightView } from "@audit/web-core/docs/workspace-layout"
import { LEFT_VIEWS, RIGHT_VIEWS } from "@audit/web-core/docs/workspace-layout"
import type { TreeOrder } from "@audit/web-core/docs/tree"

interface ViewTab<V extends string> {
  readonly value: V
  readonly label: string
  readonly icon: ComponentType<{ className?: string; "aria-hidden"?: boolean | "true" }>
}

/**
 * A side pane: a row of icon tabs (each with its name as a tooltip, as in Obsidian's sidebars)
 * above the selected view.
 */
function SidePane<V extends string>({
  label,
  views,
  value,
  onValueChange,
  children,
  end,
}: {
  readonly label: string
  readonly views: ReadonlyArray<ViewTab<V>>
  readonly value: V
  readonly onValueChange: (value: V) => void
  readonly children: (view: V) => ReactNode
  readonly end?: ReactNode
}) {
  // On a phone the row is narrower than its tabs: a fade marks the ones scrolled out of view.
  const [fadeRef, fadeClass] = useScrollFade()
  return (
    <Tabs
      value={value}
      onValueChange={(next) => {
        const found = views.find((view) => view.value === next)
        if (found !== undefined) onValueChange(found.value)
      }}
      className="flex h-full min-h-0 flex-col gap-0"
    >
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-hairline px-1.5 max-md:h-14">
        <TabsList
          ref={fadeRef}
          aria-label={label}
          className={`min-w-0 flex-1 gap-0.5 overflow-x-auto border-none ${fadeClass}`}
        >
          {views.map((view) => (
            <Tooltip key={view.value}>
              <TooltipTrigger
                render={
                  <TabsTrigger
                    value={view.value}
                    aria-label={view.label}
                    className="inline-flex size-7 shrink-0 items-center justify-center rounded-md p-0 text-fg-muted hover:bg-tint data-[active]:bg-tint data-[active]:text-fg-strong max-md:size-11"
                  />
                }
              >
                <view.icon aria-hidden="true" className="size-4" />
              </TooltipTrigger>
              <TooltipContent>{view.label}</TooltipContent>
            </Tooltip>
          ))}
        </TabsList>
        {end}
      </div>
      {views.map((view) => (
        <TabsContent
          key={view.value}
          value={view.value}
          className="min-h-0 flex-1 overflow-y-auto px-3 pb-4"
        >
          {children(view.value)}
        </TabsContent>
      ))}
    </Tabs>
  )
}

export interface LeftSidebarProps {
  readonly view: LeftView
  readonly onViewChange: (view: LeftView) => void
  /** The file tree, rendered by the workspace. */
  readonly files: ReactNode
  /** New document and vault buttons, first in the file tree's toolbar. */
  readonly fileActions: ReactNode
  readonly order: TreeOrder
  readonly onOrderChange: (order: TreeOrder) => void
  readonly autoReveal: boolean
  readonly onAutoRevealChange: (next: boolean) => void
  readonly onCollapseAll: () => void
  readonly onExpandAll: () => void
  readonly onReveal: () => void
  readonly projectId: ProjectId | null
  readonly projectKey: string | null
  /** The docs of the tree, for `path:` searches. */
  readonly docs: ReadonlyArray<DocNode>
  readonly bookmarks: ReadonlyArray<Bookmark>
  readonly onRemoveBookmark: (id: DocId) => void
  readonly onClose: () => void
  /** Query typed into the search view (Ctrl/⌘+Shift+F with a selection fills it). */
  readonly search: string
  readonly onSearchChange: (query: string) => void
}

/** Files, Search, Tags and Bookmarks, as in Obsidian's left sidebar. */
export const LeftSidebar = (props: LeftSidebarProps) => {
  const { t } = useLingui()
  const views: ReadonlyArray<ViewTab<LeftView>> = LEFT_VIEWS.map((value) => {
    switch (value) {
      case "files":
        return { value, label: t`Files`, icon: Folder }
      case "search":
        return { value, label: t`Search`, icon: Search }
      case "tags":
        return { value, label: t`Tags`, icon: Hash }
      case "bookmarks":
        return { value, label: t`Bookmarks`, icon: BookmarkIcon }
    }
  })
  return (
    <SidePane
      label={t`Left sidebar`}
      views={views}
      value={props.view}
      onValueChange={props.onViewChange}
      end={<PaneClose label={t`Collapse left sidebar`} onClick={props.onClose} />}
    >
      {(view) => {
        switch (view) {
          case "files":
            return <FilesView {...props} />
          case "search":
            return (
              <SearchView
                projectId={props.projectId}
                docs={props.docs}
                query={props.search}
                onQueryChange={props.onSearchChange}
              />
            )
          case "tags":
            return (
              <div className="pt-3">
                <TagTree selected={undefined} />
              </div>
            )
          case "bookmarks":
            return <BookmarksView bookmarks={props.bookmarks} onRemove={props.onRemoveBookmark} />
        }
      }}
    </SidePane>
  )
}

const PaneClose = ({
  label,
  onClick,
}: {
  readonly label: string
  readonly onClick: () => void
}) => (
  <Tooltip>
    <TooltipTrigger
      render={
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          onClick={onClick}
          className="max-md:hidden"
        />
      }
    >
      <X aria-hidden="true" />
    </TooltipTrigger>
    <TooltipContent>{label}</TooltipContent>
  </Tooltip>
)

const ToolbarButton = ({
  label,
  pressed,
  onClick,
  children,
}: {
  readonly label: string
  readonly pressed?: boolean
  readonly onClick: () => void
  readonly children: ReactNode
}) => (
  <Tooltip>
    <TooltipTrigger
      render={
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          aria-pressed={pressed}
          onClick={onClick}
          className="text-fg-muted aria-pressed:bg-tint aria-pressed:text-fg-strong"
        />
      }
    >
      {children}
    </TooltipTrigger>
    <TooltipContent>{label}</TooltipContent>
  </Tooltip>
)

const FilesView = (props: LeftSidebarProps) => {
  const { t } = useLingui()
  const orders: ReadonlyArray<{ readonly value: TreeOrder; readonly label: string }> = [
    { value: "manual", label: t`Manual order` },
    { value: "title-asc", label: t`Title (A to Z)` },
    { value: "title-desc", label: t`Title (Z to A)` },
    { value: "updated-desc", label: t`Modified time (new to old)` },
    { value: "updated-asc", label: t`Modified time (old to new)` },
  ]
  return (
    <div className="space-y-2 pt-2">
      <Toolbar aria-label={t`File tree`} className="flex items-center gap-0.5">
        {props.fileActions}
        <Menu>
          <Tooltip>
            <TooltipTrigger
              render={
                <MenuTrigger
                  render={
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t`Change sort order`}
                      className="text-fg-muted"
                    />
                  }
                />
              }
            >
              <ArrowDownWideNarrow aria-hidden="true" />
            </TooltipTrigger>
            <TooltipContent>{t`Change sort order`}</TooltipContent>
          </Tooltip>
          <MenuContent align="start">
            <MenuRadioGroup
              value={props.order}
              onValueChange={(value) => {
                const found = orders.find((order) => order.value === value)
                if (found !== undefined) props.onOrderChange(found.value)
              }}
            >
              <MenuLabel>{t`Sort by`}</MenuLabel>
              {orders.map((order) => (
                <MenuRadioItem key={order.value} closeOnClick value={order.value}>
                  {order.label}
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuContent>
        </Menu>
        <ToolbarButton
          label={t`Auto-reveal current document`}
          pressed={props.autoReveal}
          onClick={() => props.onAutoRevealChange(!props.autoReveal)}
        >
          <Crosshair aria-hidden="true" />
        </ToolbarButton>
        <ToolbarButton label={t`Reveal current document`} onClick={props.onReveal}>
          <GitFork aria-hidden="true" />
        </ToolbarButton>
        <ToolbarButton label={t`Collapse all`} onClick={props.onCollapseAll}>
          <ChevronsDownUp aria-hidden="true" />
        </ToolbarButton>
        <ToolbarButton label={t`Expand all`} onClick={props.onExpandAll}>
          <ChevronsUpDown aria-hidden="true" />
        </ToolbarButton>
      </Toolbar>
      {props.files}
    </div>
  )
}

/**
 * Search across the docs, with the operators our search understands: words (all must match) and
 * `tag:area/sub`. Results show the matching text and open in the current tab.
 */
const SearchView = ({
  projectId,
  docs,
  query,
  onQueryChange,
}: {
  readonly projectId: ProjectId | null
  readonly docs: ReadonlyArray<DocNode>
  readonly query: string
  readonly onQueryChange: (query: string) => void
}) => {
  const { t } = useLingui()
  const [scope, setScope] = useState<"here" | "all">("here")
  const inputRef = useRef<HTMLInputElement>(null)
  // As in Obsidian, opening the search view puts the cursor in its box.
  useEffect(() => {
    inputRef.current?.focus()
  }, [])
  const parsed = parseDocSearch(query)
  const q = parsed.words
  const titlesOnly = q === "" && parsed.file.length > 0
  const results = useQuery({
    ...searchResultsQuery({
      q,
      types: "doc",
      limit: 50,
      ...(scope === "here" && projectId !== null ? { projectId } : {}),
    }),
    enabled: q !== "",
    placeholderData: keepPreviousData,
  })
  // `file:` alone needs no full-text search: the title matches answer it.
  const titles = useQuery({
    ...docSwitchQuery(parsed.file[0] ?? ""),
    enabled: titlesOnly,
    placeholderData: keepPreviousData,
  })
  const answer = titlesOnly ? titles : results
  const hits: ReadonlyArray<{
    readonly id: DocId
    readonly title: string
    readonly url: string
    readonly snippet: string
  }> = (
    titlesOnly
      ? (titles.data ?? [])
          .filter(
            (hit, index, all) => all.findIndex((other) => other.docId === hit.docId) === index,
          )
          .filter((hit) => scope === "all" || projectId === null || hit.projectId === projectId)
          .map((hit) => ({
            id: hit.docId,
            title: hit.title,
            url: docHref(hit.docId, hit.projectKey),
            snippet: "",
          }))
      : (results.data?.hits ?? []).map((hit) => ({
          id: hit.entityId as DocId,
          title: hit.title,
          url: hit.url,
          snippet: hit.snippet,
        }))
  ).filter((hit) => matchesDocSearch(parsed, hit.id, hit.title, docs))
  return (
    <div className="space-y-3 pt-3 text-sm">
      <div className="flex items-center gap-1">
        <Input
          type="search"
          aria-label={t`Search documents`}
          placeholder={t`Search…`}
          ref={inputRef}
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          className="h-8"
        />
        {projectId !== null && (
          <Menu>
            <MenuTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t`Search options`}
                  className="text-fg-muted"
                />
              }
            >
              <SlidersHorizontal aria-hidden="true" />
            </MenuTrigger>
            <MenuContent align="end">
              <MenuRadioGroup
                value={scope}
                onValueChange={(value) => setScope(value === "all" ? "all" : "here")}
              >
                <MenuLabel>{t`Search in`}</MenuLabel>
                <MenuRadioItem closeOnClick value="here">{t`This project`}</MenuRadioItem>
                <MenuRadioItem closeOnClick value="all">{t`Everything I can see`}</MenuRadioItem>
              </MenuRadioGroup>
            </MenuContent>
          </Menu>
        )}
      </div>
      {q === "" && !titlesOnly ? (
        <dl className="space-y-1 text-xs text-fg-muted">
          <div>
            <dt className="inline font-mono text-fg">{t`word other`}</dt>{" "}
            <dd className="inline">{t`docs with both words`}</dd>
          </div>
          <div>
            <dt className="inline font-mono text-fg">tag:area/sub</dt>{" "}
            <dd className="inline">{t`docs with the tag or one nested under it`}</dd>
          </div>
          <div>
            <dt className="inline font-mono text-fg">file:plan</dt>{" "}
            <dd className="inline">{t`docs whose title has the text`}</dd>
          </div>
          <div>
            <dt className="inline font-mono text-fg">path:"Weekly notes"</dt>{" "}
            <dd className="inline">{t`docs inside a folder with that name`}</dd>
          </div>
        </dl>
      ) : answer.isPending ? (
        <LoadingRows />
      ) : answer.isError ? (
        <ErrorMessage error={answer.error} />
      ) : hits.length === 0 ? (
        <EmptyState size="sm" icon={Search} title={t`No matches.`} />
      ) : (
        <>
          <p className="text-xs text-fg-muted" aria-live="polite">
            {t`${hits.length} results`}
          </p>
          <ul aria-label={t`Search results`} className="space-y-2">
            {hits.map((hit) => (
              <li key={hit.id}>
                <Link
                  to={hit.url}
                  className="block rounded-md px-2 py-1 hover:bg-tint focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none"
                >
                  <span className="flex items-center gap-1.5 font-medium text-fg">
                    <FileText aria-hidden="true" className="size-3.5 shrink-0 text-fg-muted" />
                    <span className="truncate">{hit.title}</span>
                  </span>
                  {hit.snippet !== "" && (
                    <span className="mt-0.5 line-clamp-3 text-xs text-fg-muted">
                      {snippetParts(hit.snippet).map((part, index) =>
                        part.mark ? (
                          <mark key={index} className="rounded-sm bg-warning/30 text-fg">
                            {part.text}
                          </mark>
                        ) : (
                          <span key={index}>{part.text}</span>
                        ),
                      )}
                    </span>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}

const BookmarksView = ({
  bookmarks,
  onRemove,
}: {
  readonly bookmarks: ReadonlyArray<Bookmark>
  readonly onRemove: (id: DocId) => void
}) => {
  const { t } = useLingui()
  if (bookmarks.length === 0) {
    return (
      <div className="pt-3">
        <EmptyState
          size="sm"
          icon={BookmarkIcon}
          title={t`No bookmarks yet.`}
          description={t`Choose Bookmark in a document's menu to keep it here.`}
        />
      </div>
    )
  }
  return (
    <ul aria-label={t`Bookmarks`} className="space-y-px pt-2 text-sm">
      {bookmarks.map((bookmark) => (
        <li key={bookmark.id} className="group flex items-center gap-1 rounded-md hover:bg-tint/60">
          <Link
            to={docHref(bookmark.id, bookmark.projectKey)}
            className="flex min-w-0 flex-1 items-center gap-1.5 rounded px-2 py-1 text-fg-muted hover:text-fg focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none"
          >
            <FileText aria-hidden="true" className="size-3.5 shrink-0" />
            <span className="truncate">{bookmark.title}</span>
          </Link>
          <button
            type="button"
            aria-label={t`Remove bookmark ${bookmark.title}`}
            onClick={() => onRemove(bookmark.id)}
            className="inline-flex size-6 items-center justify-center rounded text-fg-muted opacity-0 group-hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none pointer-coarse:size-11 pointer-coarse:opacity-100"
          >
            <X aria-hidden="true" className="size-3.5" />
          </button>
        </li>
      ))}
    </ul>
  )
}

export interface RightSidebarProps {
  readonly docId: DocId | null
  readonly view: RightView
  readonly onViewChange: (view: RightView) => void
  readonly editor: Editor | null
  readonly pending: PendingAnchor | null
  readonly onPendingDone: () => void
  readonly currentUserId: string | null
  readonly projectKey: string | null
  readonly timezone: string
  readonly onClose: () => void
}

/**
 * Backlinks, outgoing links, outline, tags, properties and the local graph of the active note, as
 * in Obsidian's right sidebar, plus the team's comments and versions.
 */
export const RightSidebar = (props: RightSidebarProps) => {
  const { t } = useLingui()
  const views: ReadonlyArray<ViewTab<RightView>> = RIGHT_VIEWS.map((value) => {
    switch (value) {
      case "backlinks":
        return { value, label: t`Backlinks`, icon: Link2 }
      case "outgoing":
        return { value, label: t`Outgoing links`, icon: ArrowUpRight }
      case "outline":
        return { value, label: t`Outline`, icon: ListTree }
      case "tags":
        return { value, label: t`Tags`, icon: Hash }
      case "properties":
        return { value, label: t`Properties`, icon: SlidersHorizontal }
      case "graph":
        return { value, label: t`Local graph`, icon: Waypoints }
      case "comments":
        return { value, label: t`Comments`, icon: MessageSquare }
      case "versions":
        return { value, label: t`Versions`, icon: History }
    }
  })
  return (
    <SidePane
      label={t`Document panel`}
      views={views}
      value={props.view}
      onValueChange={props.onViewChange}
      end={<PaneClose label={t`Collapse right sidebar`} onClick={props.onClose} />}
    >
      {(view) =>
        props.docId === null ? (
          <div className="pt-3">
            <EmptyState size="sm" icon={FileText} title={t`No document is open.`} />
          </div>
        ) : (
          <RightView {...props} docId={props.docId} view={view} />
        )
      }
    </SidePane>
  )
}

const RightView = ({
  docId,
  view,
  editor,
  pending,
  onPendingDone,
  currentUserId,
  projectKey,
  timezone,
}: RightSidebarProps & { readonly docId: DocId }) => {
  const { t } = useLingui()
  const detail = useQuery(docQuery(docId))
  const comments = useQuery({ ...commentsQuery(docId), enabled: view === "comments" })
  if (detail.isPending) return <LoadingRows />
  if (detail.isError) return <ErrorMessage error={detail.error} />
  const doc = detail.data
  const role = doc.myRole
  const canWrite = role === "manager" || role === "editor"
  const canComment = canWrite || role === "commenter"
  switch (view) {
    case "backlinks":
      return <LinksPane docId={docId} editor={editor} sections="backlinks" />
    case "outgoing":
      return <LinksPane docId={docId} editor={editor} sections="outgoing" />
    case "outline":
      return <OutlinePane editor={editor} />
    case "tags":
      return <DocTags editor={editor} />
    case "properties":
      return (
        <div className="space-y-4 pt-3">
          <TypedProperties doc={doc} canWrite={canWrite} timezone={timezone} />
          <PropertiesPanel
            doc={doc}
            projectKey={projectKey}
            canWrite={canWrite}
            isManager={role === "manager"}
          />
        </div>
      )
    case "graph":
      return <LocalGraphPane docId={docId} title={doc.title} projectKey={projectKey} />
    case "comments":
      return (
        <CommentsPanel
          docId={docId}
          comments={comments.data ?? []}
          loading={comments.isPending}
          canComment={canComment}
          canManage={canWrite}
          pending={pending}
          onPendingDone={onPendingDone}
          currentUserId={currentUserId ?? ""}
        />
      )
    case "versions":
      return <VersionsPanel docId={docId} canWrite={canWrite} />
    default:
      return <p className="pt-3 text-sm text-fg-muted">{t`Nothing to show.`}</p>
  }
}

/** The tags used in the open note, with how often, as in Obsidian's Tags view for a note. */
const DocTags = ({ editor }: { readonly editor: Editor | null }) => {
  const { t } = useLingui()
  const json = useEditorDoc(editor)
  const tags = useMemo(() => (json === null ? [] : tagsOfDoc(json)), [json])
  if (tags.length === 0) {
    return (
      <div className="pt-3">
        <EmptyState
          size="sm"
          icon={Hash}
          title={t`No tags in this document.`}
          description={t`Type # and a name to tag it.`}
        />
      </div>
    )
  }
  return (
    <ul aria-label={t`Tags in this document`} className="space-y-1 pt-3 text-sm">
      {tags.map((tag) => (
        <li key={tag.path} className="flex items-center justify-between gap-2">
          <TagChip path={tag.path} />
          <span className="text-xs text-fg-muted tabular-nums">{tag.count}</span>
        </li>
      ))}
    </ul>
  )
}
