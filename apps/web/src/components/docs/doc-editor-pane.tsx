import { useCallback, useEffect, useRef, useState } from "react"
import { Trans, useLingui } from "@lingui/react/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Lock,
  Pencil,
  SlidersHorizontal,
  X,
} from "lucide-react"
import type { Editor } from "@tiptap/core"
import type { DocDetail, DocNode } from "@audit/domain/docs/schema"
import type { DocId, ProjectId } from "@audit/domain/ids"
import { WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import { Button } from "@audit/ui/button.tsx"
import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuItem,
  MenuSeparator,
  MenuShortcut,
  MenuTrigger,
} from "@audit/ui/menu.tsx"
import { callApi } from "@audit/web-core/api"
import { clockVars } from "@audit/editor/template-vars"
import { projectsQuery, sessionQuery } from "@audit/web-core/queries"
import { useRecordRecent } from "../../lib/search.ts"
import { modKey } from "@audit/web-core/platform"
import { EmptyState, ErrorMessage, LoadingRows } from "../feedback.tsx"
import { errorKind } from "@audit/web-core/errors"
import { EntityActionsButton } from "../actions/entity-menu.tsx"
import { useAiPageContext } from "../ai/ai-store.ts"
import type { AnchorRange } from "@audit/web-core/editor/comments-anchor"
import { DocEditor } from "./collab-editor.tsx"
import { DocAiMenu } from "./doc-ai-menu.tsx"
import { FindBar } from "../editor/find-bar.tsx"
import { focusEditor, focusEnd } from "@audit/web-core/editor/focus-editor"
import { MobileToolbar } from "../editor/mobile-toolbar.tsx"
import { editorSurface, type TextSurface } from "@audit/web-core/docs/text-surface"
import { clearTabSources, openTab, setTabView, viewOf } from "@audit/web-core/docs/tabs"
import { sourceModeAvailable, vimKeysEnabled } from "@audit/web-core/source-mode"
import { Tooltip, TooltipContent, TooltipTrigger } from "@audit/ui/tooltip.tsx"
import { DailyNotePanel } from "./daily-note.tsx"
import { TypedProperties } from "./typed-properties.tsx"
import { commentsQuery, docQuery, invalidateDoc } from "@audit/web-core/docs/queries"
import { type PaneCommand } from "@audit/web-core/docs/pane-commands"
import type { Collaborator } from "./status-bar.tsx"
import type { SyncState } from "@audit/web-core/docs/sync-state"
import { useDocTabs } from "./doc-tabs.ts"
import { usePaneCommands } from "./workspace-hooks.ts"
import { useCopyMarkdown } from "../editor/editor-hooks.ts"

/** Stable caret colour per user, so co-editors can tell each other apart. */
const PALETTE = ["#2563eb", "#db2777", "#16a34a", "#ea580c", "#7c3aed", "#0891b2"]

const colorFor = (seed: string) => {
  let hash = 0
  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return PALETTE[hash % PALETTE.length] ?? PALETTE[0] ?? "#2563eb"
}

/** Anchors of open, top-level comments, as decorations for the editor. */
const anchorsOf = (
  comments: ReadonlyArray<{
    id: string
    resolvedAt: unknown
    parentCommentId: unknown
    anchor: { from?: unknown; to?: unknown } | null
  }>,
): ReadonlyArray<AnchorRange> =>
  comments.flatMap((comment) => {
    const anchor = comment.anchor
    if (comment.resolvedAt !== null || comment.parentCommentId !== null || anchor === null)
      return []
    const { from, to } = anchor
    return typeof from === "string" && typeof to === "string" ? [{ id: comment.id, from, to }] : []
  })

/** Back and forward through what the pane's tab has shown, as the arrows in Obsidian's view header. */
export interface PaneHistory {
  readonly canBack: boolean
  readonly canForward: boolean
  readonly onBack: () => void
  readonly onForward: () => void
}

export interface DocEditorPaneProps {
  readonly docId: DocId
  readonly projectId: ProjectId | null
  readonly projectKey: string | null
  readonly template?: string | undefined
  readonly onTemplateDone?: (() => void) | undefined
  /** The main pane reports its comment selections to the workspace and offers focus mode. */
  readonly primary: boolean
  readonly onEditor?: ((editor: Editor | null) => void) | undefined
  readonly onSelectionComment?:
    | ((anchor: { from: string; to: string }, quote: string) => void)
    | undefined
  readonly onOpenSide?: (() => void) | undefined
  readonly onOpenBelow?: (() => void) | undefined
  readonly onNewSubDoc?: (() => void) | undefined
  readonly onImportVault?: (() => void) | undefined
  readonly onReveal?: (() => void) | undefined
  readonly onToggleBookmark?: (() => void) | undefined
  readonly bookmarked?: boolean | undefined
  readonly focused?: boolean | undefined
  readonly onToggleFocus?: (() => void) | undefined
  readonly onSplit?: { readonly onClose: () => void; readonly onSwap: () => void } | undefined
  readonly history?: PaneHistory | undefined
  /** Readable line length: the text keeps a comfortable measure. */
  readonly readable: boolean
  readonly onReadableChange: (readable: boolean) => void
  /** The docs of the tree, to show where the doc sits (its folders) in the header. */
  readonly docs: ReadonlyArray<DocNode>
  readonly onPresence?: ((users: ReadonlyArray<Collaborator>) => void) | undefined
  readonly onSync?: ((state: SyncState) => void) | undefined
  /** Phones: the formatting bar above the keyboard. */
  readonly compact: boolean
}

/** One note: its view header, inline title, properties and editor. Used by every tab group. */
export const DocEditorPane = (props: DocEditorPaneProps) => {
  const { t } = useLingui()
  const detail = useQuery(docQuery(props.docId))
  const session = useQuery(sessionQuery)
  useRecordRecent(props.docId)
  if (detail.isPending || session.isPending) return <LoadingRows />
  if (detail.isError) {
    const kind = errorKind(detail.error)
    if (kind !== "notFound" && kind !== "forbidden") return <ErrorMessage error={detail.error} />
    // Hidden and deleted read the same, so the notice tells nothing about a doc kept from them.
    return (
      <div className="m-auto w-full max-w-md p-4">
        <EmptyState
          icon={Lock}
          title={t`You can’t open this document`}
          description={t`It may be private, or it no longer exists.`}
        />
      </div>
    )
  }
  if (session.isError) return <ErrorMessage error={session.error} />
  if (session.data === null) return <LoadingRows />
  return (
    <DocPaneBody
      {...props}
      doc={detail.data}
      me={{
        id: session.data.userId,
        name: session.data.displayName,
        timezone: session.data.timezone,
        workspaceName: session.data.workspace.name,
        sourceMode: sourceModeAvailable(session.data),
        vimKeys: vimKeysEnabled(session.data),
      }}
    />
  )
}

/** The doc's folders, outermost first. */
const foldersOf = (docs: ReadonlyArray<DocNode>, doc: DocDetail) => {
  const byId = new Map(docs.map((node) => [node.id as string, node]))
  const out: DocNode[] = []
  let parent = byId.get(doc.parentId)
  while (parent !== undefined && !out.includes(parent)) {
    out.unshift(parent)
    parent = byId.get(parent.parentId)
  }
  return out
}

const HeaderButton = ({
  label,
  onClick,
  disabled,
  children,
}: {
  readonly label: string
  readonly onClick: () => void
  readonly disabled?: boolean
  readonly children: React.ReactNode
}) => (
  <Tooltip>
    <TooltipTrigger
      render={
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
          className="text-fg-muted"
        />
      }
    >
      {children}
    </TooltipTrigger>
    <TooltipContent>{label}</TooltipContent>
  </Tooltip>
)

const DocPaneBody = ({
  doc,
  me,
  docId,
  projectId,
  projectKey,
  template,
  onTemplateDone,
  primary,
  onEditor,
  onSelectionComment,
  onOpenSide,
  onOpenBelow,
  onNewSubDoc,
  onImportVault,
  onReveal,
  onToggleBookmark,
  bookmarked,
  focused,
  onToggleFocus,
  onSplit,
  history,
  readable,
  onReadableChange,
  docs,
  onPresence,
  onSync,
  compact,
}: DocEditorPaneProps & {
  readonly doc: DocDetail
  readonly me: {
    readonly id: string
    readonly name: string
    readonly timezone: string
    readonly workspaceName: string
    /** The workspace and this person both allow source mode. */
    readonly sourceMode: boolean
    readonly vimKeys: boolean
  }
}) => {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const role = doc.myRole
  const canWrite = role === "manager" || role === "editor"
  const canComment = canWrite || role === "commenter"
  const comments = useQuery(commentsQuery(docId))
  const projects = useQuery({ ...projectsQuery, enabled: projectId !== null })
  const [title, setTitle] = useState(doc.title)
  const [titleFor, setTitleFor] = useState(doc.title)
  const [titleEditing, setTitleEditing] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [editor, setEditor] = useState<Editor | null>(null)
  const [find, setFind] = useState<{ readonly replace: boolean; readonly request: number } | null>(
    null,
  )
  const [propertiesOpen, setPropertiesOpen] = useState(true)
  const [addingProperty, setAddingProperty] = useState(false)
  const hasProperties = Object.keys(doc.properties).length > 0
  const editorRef = useRef<Editor | null>(null)
  const sourceRef = useRef<TextSurface | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const titleRef = useRef<HTMLTextAreaElement>(null)
  const copyMarkdown = useCopyMarkdown()
  useAiPageContext(docId)
  const anchors = anchorsOf(comments.data ?? [])
  const tabs = useDocTabs()
  const view = viewOf(
    tabs.tabs.find((tab) => tab.id === docId),
    canWrite,
    me.sourceMode,
  )
  const editing = view !== "read"
  const source = view === "source"

  // A rename elsewhere (the tree, a collaborator) shows here unless the title is being edited.
  if (titleFor !== doc.title) {
    setTitleFor(doc.title)
    if (!titleEditing) setTitle(doc.title)
  }

  // The title being sent, so Enter then the blur that follows send it once; and the newest version
  // a rename returned, as the doc query may not have refetched before the next rename.
  const sentTitle = useRef<string | null>(null)
  const renamedVersion = useRef(0)

  // Enter in the title before the note could take a caret: it goes to the note's start once it can,
  // unless focus moved somewhere else meanwhile.
  const caretToStart = useRef(false)
  useEffect(() => {
    if (editor === null) return
    const settle = () => {
      if (!caretToStart.current || !editor.isEditable) return
      caretToStart.current = false
      const focused = document.activeElement
      if (focused === document.body || focused === editor.view.dom) {
        editor.view.focus()
        editor.commands.focus("start")
      }
    }
    settle()
    editor.on("update", settle)
    return () => {
      editor.off("update", settle)
    }
  }, [editor])

  // The workspace switch (or the person's opt-in) went off: every source tab returns to live preview.
  useEffect(() => {
    if (!me.sourceMode) clearTabSources()
  }, [me.sourceMode])

  const rename = useMutation({
    // One rename at a time, each with the version the previous one left.
    scope: { id: `doc-title:${docId}` },
    mutationFn: (next: string) =>
      callApi((api) =>
        api.docs.rename({
          params: { docId },
          payload: {
            title: next,
            version: Math.max(
              queryClient.getQueryData(docQuery(docId).queryKey)?.version ?? doc.version,
              renamedVersion.current,
            ),
          },
        }),
      ),
    onSuccess: (renamed) => {
      renamedVersion.current = Math.max(renamedVersion.current, renamed.version)
      if (sentTitle.current === renamed.title) sentTitle.current = null
      setError(null)
      void invalidateDoc(queryClient, docId)
    },
    onError: (failed) => {
      sentTitle.current = null
      setError(failed)
    },
  })

  const commitTitle = () => {
    const next = title.replaceAll("\n", " ").trim()
    if (next === "" || (next === doc.title && sentTitle.current === null)) {
      setTitle(doc.title)
      return
    }
    if (next === (sentTitle.current ?? doc.title)) return
    sentTitle.current = next
    rename.mutate(next)
  }

  /** The editor showing the doc, for Copy as Markdown and the AI actions. */
  const surface = (): TextSurface | null => {
    if (source) return sourceRef.current
    return editorRef.current === null ? null : editorSurface(editorRef.current)
  }

  const reportEditor = useCallback(
    (next: Editor | null) => {
      setEditor(next)
      onEditor?.(next)
    },
    [onEditor],
  )

  const onCommand = useCallback(
    (command: PaneCommand) => {
      if (command === "title") {
        if (titleRef.current === null) return false
        titleRef.current.focus()
        titleRef.current.select()
        return true
      }
      if (command === "focus") {
        if (source) {
          const field = [
            ...(scrollRef.current?.querySelectorAll<HTMLElement>(
              "textarea, [contenteditable='true']",
            ) ?? []),
          ].find((candidate) => candidate !== titleRef.current)
          field?.focus()
          return field !== undefined
        }
        const current = editorRef.current
        if (current === null || current.isDestroyed) return false
        focusEditor(current)
        return true
      }
      setFind((previous) => ({
        replace: command === "replace" && canWrite,
        request: (previous?.request ?? 0) + 1,
      }))
      return true
    },
    [canWrite, source],
  )
  usePaneCommands(docId, onCommand)

  const folders = foldersOf(docs, doc)
  const views: ReadonlyArray<"read" | "edit" | "source"> = canWrite
    ? me.sourceMode
      ? ["read", "edit", "source"]
      : ["read", "edit"]
    : []

  const measure = readable ? "mx-auto w-full max-w-[44rem]" : "w-full"

  return (
    <article
      aria-label={doc.title || t`Untitled`}
      className="flex h-full min-h-0 flex-col"
      onKeyDownCapture={(event) => {
        if (!(event.ctrlKey || event.metaKey) || event.altKey) return
        if (event.code === "KeyF" && !event.shiftKey) {
          event.preventDefault()
          event.stopPropagation()
          onCommand("find")
        } else if (event.code === "KeyH" && !event.shiftKey) {
          event.preventDefault()
          event.stopPropagation()
          onCommand("replace")
        }
      }}
    >
      <header className="flex h-9 shrink-0 items-center gap-1 px-2 text-sm print:hidden">
        {history !== undefined && (
          <div className="flex items-center">
            <HeaderButton
              label={t`Navigate back`}
              onClick={history.onBack}
              disabled={!history.canBack}
            >
              <ArrowLeft aria-hidden="true" />
            </HeaderButton>
            <HeaderButton
              label={t`Navigate forward`}
              onClick={history.onForward}
              disabled={!history.canForward}
            >
              <ArrowRight aria-hidden="true" />
            </HeaderButton>
          </div>
        )}
        {/* The main note's path and title are in the page breadcrumb, its tab and its inline title. */}
        {primary ? (
          <div className="flex-1" />
        ) : (
          <nav aria-label={t`Location`} className="min-w-0 flex-1 text-center">
            <ol className="inline-flex max-w-full min-w-0 items-center gap-1 text-fg-muted">
              {folders.slice(-2).map((folder) => (
                <li key={folder.id} className="flex min-w-0 items-center gap-1 max-sm:hidden">
                  <span className="truncate">{folder.title || t`Untitled`}</span>
                  <span aria-hidden="true">/</span>
                </li>
              ))}
              <li className="truncate text-fg" aria-current="page">
                {doc.title || t`Untitled`}
              </li>
            </ol>
          </nav>
        )}
        <div className="flex shrink-0 items-center gap-0.5">
          <DocAiMenu docId={docId} title={doc.title} canWrite={canWrite} surface={surface} />
          {canWrite && (
            <HeaderButton
              label={
                editing
                  ? t`Switch to reading view (${modKey()}+E)`
                  : t`Switch to editing view (${modKey()}+E)`
              }
              onClick={() => setTabView(docId, editing ? "read" : "edit")}
            >
              {editing ? <BookOpen aria-hidden="true" /> : <Pencil aria-hidden="true" />}
            </HeaderButton>
          )}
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
                        aria-label={t`View options`}
                        className="text-fg-muted"
                      />
                    }
                  />
                }
              >
                <SlidersHorizontal aria-hidden="true" />
              </TooltipTrigger>
              <TooltipContent>{t`View options`}</TooltipContent>
            </Tooltip>
            <MenuContent align="end" className="min-w-60">
              <MenuGroup>
                {views.includes("source") && (
                  <MenuItem onClick={() => setTabView(docId, source ? "edit" : "source")}>
                    {source ? t`Leave source mode` : t`Source mode`}
                  </MenuItem>
                )}
                {canWrite && (
                  <MenuItem
                    onClick={() => {
                      setPropertiesOpen(true)
                      setAddingProperty(true)
                    }}
                  >
                    {t`Add property`}
                  </MenuItem>
                )}
                <MenuItem onClick={() => onReadableChange(!readable)}>
                  {readable ? t`Use the full line length` : t`Readable line length`}
                </MenuItem>
                {primary && onToggleFocus !== undefined && (
                  <MenuItem onClick={onToggleFocus}>
                    {focused === true ? t`Exit focus mode` : t`Focus mode`}
                    <MenuShortcut>{modKey()}+.</MenuShortcut>
                  </MenuItem>
                )}
              </MenuGroup>
              <MenuSeparator />
              <MenuGroup>
                <MenuItem onClick={() => onCommand("find")}>
                  {t`Find…`}
                  <MenuShortcut>{modKey()}+F</MenuShortcut>
                </MenuItem>
                {canWrite && (
                  <MenuItem onClick={() => onCommand("replace")}>
                    {t`Find and replace…`}
                    <MenuShortcut>{modKey()}+H</MenuShortcut>
                  </MenuItem>
                )}
              </MenuGroup>
              <MenuSeparator />
              <MenuGroup>
                {onOpenSide !== undefined && (
                  <MenuItem onClick={onOpenSide}>{t`Split right`}</MenuItem>
                )}
                {onOpenBelow !== undefined && (
                  <MenuItem onClick={onOpenBelow}>{t`Split down`}</MenuItem>
                )}
                {onToggleBookmark !== undefined && (
                  <MenuItem onClick={onToggleBookmark}>
                    {bookmarked === true ? t`Remove bookmark` : t`Bookmark`}
                  </MenuItem>
                )}
                {onReveal !== undefined && (
                  <MenuItem onClick={onReveal}>{t`Reveal in file tree`}</MenuItem>
                )}
              </MenuGroup>
              <MenuSeparator />
              <MenuGroup>
                <MenuItem
                  onClick={() => {
                    const current = surface()
                    if (current !== null) void copyMarkdown(current.doc())
                  }}
                >
                  {t`Copy as Markdown`}
                </MenuItem>
                <MenuItem onClick={() => window.location.assign(`/api/docs/${docId}/export/md`)}>
                  {t`Export Markdown`}
                </MenuItem>
                <MenuItem onClick={() => window.location.assign(`/api/docs/${docId}/export/html`)}>
                  {t`Export HTML`}
                </MenuItem>
              </MenuGroup>
            </MenuContent>
          </Menu>
          <EntityActionsButton
            size="icon-sm"
            label={t`Actions for ${doc.title}`}
            target={{
              kind: "doc",
              doc,
              projectKey: projectKey ?? undefined,
              onRename: () => onCommand("title"),
              onOpenTab: () => openTab({ id: docId, projectKey }),
              onOpenSide,
              onOpenBelow,
              onNewSubDoc,
              onImportVault,
              onToggleBookmark,
              bookmarked,
              onReveal,
              onOpenProperties: () => {
                setPropertiesOpen(true)
                if (!hasProperties && canWrite) setAddingProperty(true)
                requestAnimationFrame(() => {
                  const panel = document.getElementById(`doc-properties-${docId}`)
                  panel?.scrollIntoView({ block: "start" })
                  panel
                    ?.querySelector<HTMLElement>("button, input, select, [role=combobox]")
                    ?.focus()
                })
              },
            }}
          />
          {onSplit !== undefined && (
            <>
              <HeaderButton label={t`Swap panes`} onClick={onSplit.onSwap}>
                <ArrowLeftRight aria-hidden="true" />
              </HeaderButton>
              <HeaderButton label={t`Close split`} onClick={onSplit.onClose}>
                <X aria-hidden="true" />
              </HeaderButton>
            </>
          )}
        </div>
      </header>

      {find !== null && editor !== null && !source && (
        <FindBar
          editor={editor}
          replace={find.replace}
          editable={editing}
          request={find.request}
          onReplaceChange={(replace) => setFind({ ...find, replace })}
          onClose={() => setFind(null)}
        />
      )}

      {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- a pointer shortcut; Ctrl+End does the same from the keyboard. */}
      <div
        ref={scrollRef}
        data-doc-scroll=""
        className="min-h-0 flex-1 overflow-y-auto"
        onMouseDown={(event) => {
          // A click in the empty space below the note goes on typing at its end.
          const current = editorRef.current
          if (event.button !== 0 || current === null || !current.isEditable || source) return
          const target = event.target as HTMLElement
          if (target !== event.currentTarget && target !== event.currentTarget.firstElementChild)
            return
          if (event.clientY <= current.view.dom.getBoundingClientRect().bottom) return
          event.preventDefault()
          focusEnd(current)
        }}
      >
        <div className={`${measure} px-6 pt-6 pb-[40vh] max-md:px-4 max-md:pt-3`}>
          {doc.icon !== null && doc.icon !== undefined && (
            <div aria-hidden="true" className="mb-1 text-4xl">
              {doc.icon}
            </div>
          )}
          {canWrite ? (
            <textarea
              ref={titleRef}
              aria-label={t`Document title`}
              value={title}
              maxLength={200}
              rows={1}
              spellCheck
              className="doc-inline-title field-sizing-content block w-full resize-none border-none bg-transparent p-0 focus:outline-none"
              onChange={(event) => setTitle(event.target.value.replaceAll("\n", " "))}
              onKeyDown={(event) => {
                if (event.key === "Enter" || (event.key === "ArrowDown" && !event.shiftKey)) {
                  // As in Obsidian: Enter or ↓ in the title goes on to the note's first line.
                  event.preventDefault()
                  commitTitle()
                  const current = editorRef.current
                  if (current !== null && current.isEditable) {
                    // Tiptap moves focus on the next frame; a key typed before it (a slow device,
                    // a fast typist) would still land in the title. Focus moves now.
                    current.view.focus()
                    current.commands.focus("start")
                  } else {
                    // Still loading: the caret goes to the start once the note can take it, and
                    // keys typed meanwhile never land in the title.
                    caretToStart.current = true
                    if (current !== null) focusEditor(current)
                    else event.currentTarget.blur()
                  }
                } else if (event.key === "Escape") {
                  setTitle(doc.title)
                  event.currentTarget.blur()
                }
              }}
              onFocus={() => setTitleEditing(true)}
              onBlur={() => {
                setTitleEditing(false)
                commitTitle()
              }}
            />
          ) : (
            <h1 className="doc-inline-title">{doc.title || t`Untitled`}</h1>
          )}
          {error !== null && <ErrorMessage error={error} />}

          {doc.dailyDate !== null && (
            <div className="mt-3">
              <DailyNotePanel doc={doc} />
            </div>
          )}
          {(hasProperties || addingProperty) && (
            <section
              id={`doc-properties-${docId}`}
              aria-label={t`Note properties`}
              className="doc-properties mt-4 print:hidden"
            >
              <button
                type="button"
                aria-expanded={propertiesOpen}
                onClick={() => setPropertiesOpen(!propertiesOpen)}
                className="flex items-center gap-1 rounded text-sm font-medium text-fg-muted hover:text-fg focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none"
              >
                {propertiesOpen ? (
                  <ChevronDown aria-hidden="true" className="size-3.5" />
                ) : (
                  <ChevronRight aria-hidden="true" className="size-3.5" />
                )}
                <Trans>Properties</Trans>
              </button>
              {propertiesOpen && (
                <div className="mt-2">
                  <TypedProperties
                    doc={doc}
                    canWrite={canWrite}
                    timezone={me.timezone}
                    adding={addingProperty}
                    onAddingChange={setAddingProperty}
                  />
                </div>
              )}
            </section>
          )}

          <div className={`mt-6 ${editing ? "" : "[&_.ProseMirror]:caret-transparent"}`}>
            <DocEditor
              docId={docId}
              parentId={projectId ?? WORKSPACE_SPACE_ID}
              projectId={projectId}
              role={role}
              user={{ name: me.name, color: colorFor(me.id) }}
              foldKey={`audit.folds.${me.id}.${docId}`}
              comments={anchors}
              template={template}
              onTemplateDone={onTemplateDone}
              templateVars={() => ({
                ...clockVars(new Date(), me.timezone),
                title: doc.title,
                user: me.name,
                project:
                  projects.data?.find((project) => project.id === projectId)?.name ??
                  me.workspaceName,
              })}
              editorRef={editorRef}
              reading={!editing}
              source={
                source
                  ? { docTitle: doc.title, vimKeys: me.vimKeys, surfaceRef: sourceRef }
                  : undefined
              }
              onPresence={onPresence}
              onSync={onSync}
              onEditor={reportEditor}
              onSelectionComment={(anchor, quote) => {
                if (primary && canComment) onSelectionComment?.(anchor, quote)
              }}
            />
          </div>
        </div>
      </div>
      {compact && editor !== null && editing && !source && <MobileToolbar editor={editor} />}
    </article>
  )
}
