/**
 * One pane of the docs workspace: a doc's title, its properties, its collaborative text with the
 * co-editors present, reading or editing, and its saved state and statistics. The pane owns the
 * doc's live connection (`web-core/docs/live-docs`): another pane on the same doc shares it, and
 * edits not yet confirmed keep it alive after the pane closes.
 */
import type { DocDetail } from "@audit/domain/docs/schema"
import type { DocId } from "@audit/domain/ids"
import type { Me } from "@audit/domain/identity/schema"
import { roleAtLeast } from "@audit/domain/roles"
import { ErrorState } from "@audit/kit/empty"
import { SkeletonText } from "@audit/kit/skeleton"
import { clockVars } from "@audit/editor/template-vars"
import { isOnline } from "@audit/web-core/connection"
import { closeLiveDoc, openLiveDoc, setLiveDocTitle } from "@audit/web-core/docs/live-docs"
import { listenPaneCommands } from "@audit/web-core/docs/pane-commands"
import { commentsQuery, docQuery } from "@audit/web-core/docs/queries"
import { docStats, textStats, type TextStats } from "@audit/web-core/docs/stats"
import { syncState, type SyncState } from "@audit/web-core/docs/sync-state"
import {
  clearTabSources,
  docTabs,
  setTabView,
  subscribeUnsavedSource,
  unsavedSourceOf,
  viewOf,
} from "@audit/web-core/docs/tabs"
import { sessionQuery } from "@audit/web-core/queries"
import { subscribeScopes } from "@audit/web-core/realtime/scopes"
import { sourceModeAvailable, vimKeysEnabled } from "@audit/web-core/source-mode"
import type { CollabUser } from "@audit/web-core/editor/collab-extensions"
import { errorKind } from "@audit/web-core/errors"
import { toast } from "@audit/web-core/toast"
import { uploadFile } from "@audit/web-core/upload"
import { t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import type { Editor } from "@tiptap/core"
import {
  createEffect,
  createMemo,
  createSignal,
  Match,
  on,
  onCleanup,
  Show,
  Suspense,
  Switch,
  type Accessor,
} from "solid-js"
import { lazy } from "../lib/lazy.ts"
import { fromStore, useOnline } from "../lib/reactive.ts"
import { preloadEditor } from "../editor/index.ts"
import { anchorOf, setPendingComment, setShownComment } from "./comments/comment-state.ts"
import { holdTyping, releaseTyping } from "./comments/typing-hold.ts"
import { holdPlace } from "./hold-place.ts"
import { caretColour } from "@audit/web-core/editor/caret-colours"
import { DailyNotePanel } from "./daily-note-panel.tsx"
import { DocPropertiesPanel } from "./doc-properties.tsx"
import { DocText } from "./doc-text.tsx"
import { PaneBar } from "./pane-bar.tsx"
import { useOpenItem } from "../lib/open-item.ts"
import { isMissing, NotFound } from "../shell/route-states.tsx"
import { StatusBar, type DocView } from "./status/status-bar.tsx"

const SourceView = lazy(() => import("./source/source-view.tsx"))
// Loaded only for a doc with kept source-mode edits.
const UnsavedSourceNotice = lazy(() =>
  import("./source/unsaved-notice.tsx").then((module) => ({ default: module.UnsavedSourceNotice })),
)

export interface PaneActions {
  /** Steps the pane's tab through its history; `undefined` when that way is empty. */
  readonly back: Accessor<(() => void) | undefined>
  readonly forward: Accessor<(() => void) | undefined>
  readonly toggleReading: () => void
  readonly openToSide?: () => void
  readonly closeSplit?: () => void
  /** Swaps the doc beside with the main one. */
  readonly swap?: () => void
  readonly rename: (title: string) => void
  readonly remove: (doc: DocDetail) => void
  readonly createDoc: (title: string) => Promise<{ readonly id: string; readonly title: string }>
  /** Opens a view of the side pane (comments, history), on phones over the doc. */
  readonly showSideView: (view: string) => void
}

export interface DocPaneProps {
  readonly docId: DocId
  readonly projectSlug: string | null
  readonly me: Me
  readonly reading: Accessor<boolean>
  readonly actions: PaneActions
  /** A template to fill the doc with once it is loaded and empty (`?template=`). */
  readonly template?: Accessor<string | undefined>
  readonly onTemplateApplied?: () => void
  /** A heading to scroll to once loaded (`?heading=`, `?anchor=`). */
  readonly heading?: Accessor<string | undefined>
  readonly onHeadingShown?: () => void
  /** The editor once it is ready, `undefined` when it goes; and each change to the text. */
  readonly onEditor: (editor: Editor | undefined) => void
  /** The element holding the text's blocks, edited or read, for the side pane. */
  readonly onSurface: (element: HTMLElement | undefined) => void
  readonly onChange: () => void
  readonly onDetail?: (doc: DocDetail | undefined) => void
  /** The pane was clicked or focused: it becomes the one the side pane follows. */
  readonly onActivate: () => void
}

export const DocPane = (props: DocPaneProps) => {
  const doc = useQuery(() => docQuery(props.docId))
  const detail = (): DocDetail | undefined => (doc.isSuccess ? doc.data : undefined)
  createEffect(() => props.onDetail?.(detail()))
  useOpenItem(() => {
    const open = detail()
    return open === undefined ? null : { kind: "doc", id: props.docId, title: open.title }
  })
  // The doc last loaded stays while it is fetched again or taken out of the cache (deleted), so
  // the open editor never reads a doc that is gone; a refusal replaces it with its error.
  let last: DocDetail | undefined
  const held = createMemo((): DocDetail | undefined => {
    const current = detail()
    if (current !== undefined) last = current
    return doc.isError ? undefined : last
  })
  const online = useOnline()
  // A doc never opened while the connection is down: its read waits for the network.
  const unreachable = () =>
    held() === undefined && (doc.fetchStatus === "paused" || errorKind(doc.error) === "network")
  const pendingBar = () => (
    <StatusBar docId={props.docId} sync={online() ? "connecting" : "offline"} />
  )

  return (
    <section
      class="flex h-full min-h-0 min-w-0 flex-1 flex-col short:h-auto"
      aria-label={detail()?.title ?? t`Doc`}
      onFocusIn={() => props.onActivate()}
      onPointerDown={() => props.onActivate()}
    >
      <Switch>
        <Match when={unreachable()}>
          <PaneBar props={props} doc={undefined} people={[]} />
          <div class="flex flex-1 items-start justify-center px-6 py-12">
            <ErrorState
              title={t`This page is not available offline.`}
              description={t`It opens once you are back online.`}
              onRetry={() => void doc.refetch()}
            />
          </div>
          {pendingBar()}
        </Match>
        <Match when={doc.isError && isMissing(doc.error)}>
          <PaneBar props={props} doc={undefined} people={[]} />
          <div class="flex flex-1 items-start justify-center px-6 py-12">
            {/* A deleted doc and one never shared read the same: neither says the other exists. */}
            <NotFound back={{ href: "/docs", label: t`Go to Docs` }} />
          </div>
        </Match>
        <Match when={doc.isError}>
          <PaneBar props={props} doc={undefined} people={[]} />
          <div class="flex flex-1 items-start justify-center px-6 py-12">
            <ErrorState
              title={t`The doc could not be loaded`}
              description={t`Check your connection and try again.`}
              onRetry={() => void doc.refetch()}
            />
          </div>
        </Match>
        <Match when={held() !== undefined}>
          <LiveDoc props={props} doc={() => held() ?? last!} />
        </Match>
        <Match when={true}>
          <PaneBar props={props} doc={undefined} people={[]} />
          <div class="mx-auto w-full max-w-prose px-6 py-10" aria-busy="true">
            <SkeletonText lines={1} class="mb-8 w-2/5" />
            <SkeletonText lines={6} />
          </div>
          <div class="flex-1" />
          {pendingBar()}
        </Match>
      </Switch>
    </section>
  )
}

/** The heading `wanted` names (its block id or its text) in a drawn text. */
const findHeading = (surface: HTMLElement, wanted: string): HTMLElement | undefined => {
  const escaped = CSS.escape(wanted)
  const byId = surface.querySelector<HTMLElement>(`[data-id="${escaped}"], [id="${escaped}"]`)
  if (byId !== null) return byId
  const text = wanted.toLocaleLowerCase()
  return [...surface.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6")].find(
    (heading) => heading.textContent?.trim().toLocaleLowerCase() === text,
  )
}

/** A loaded doc: its connection, title, properties, text and status line. */
const LiveDoc = (live: { props: DocPaneProps; doc: Accessor<DocDetail> }) => {
  const props = live.props
  const online = useOnline()
  const [failed, setFailed] = createSignal(false)
  const [unsaved, setUnsaved] = createSignal(false)
  const handlers = { onFailed: () => setFailed(true), onUnsaved: () => setUnsaved(true) }
  const connection = openLiveDoc(props.docId, handlers)
  onCleanup(() => closeLiveDoc(connection, handlers))
  // Comments, versions and saves of this doc reach only its own subscribers.
  onCleanup(subscribeScopes([`entity:${props.docId}`]))
  createEffect(() => setLiveDocTitle(props.docId, live.doc().title))

  const provider = connection.provider
  const [synced, setSynced] = createSignal(provider.isSynced)
  const [pending, setPending] = createSignal(provider.hasUnsyncedChanges)
  // Each key is sent and confirmed within moments: "Saving" holds until nothing has waited for a
  // short while, instead of the status bar changing twice on every key.
  let settle: ReturnType<typeof setTimeout> | undefined
  const follow = () => {
    setSynced(provider.isSynced)
    if (provider.hasUnsyncedChanges) {
      clearTimeout(settle)
      settle = undefined
      setPending(true)
    } else
      settle ??= setTimeout(() => {
        settle = undefined
        setPending(provider.hasUnsyncedChanges)
      }, 300)
  }
  provider.on("synced", follow)
  provider.on("unsyncedChanges", follow)
  provider.on("status", follow)
  onCleanup(() => {
    clearTimeout(settle)
    provider.off("synced", follow)
    provider.off("unsyncedChanges", follow)
    provider.off("status", follow)
  })
  const sync = (): SyncState =>
    syncState({
      unsaved: unsaved(),
      online: online() && isOnline(),
      synced: synced(),
      pending: pending(),
    })

  const canWrite = () => roleAtLeast(live.doc().myRole, "editor") && !failed()
  const canComment = () => roleAtLeast(live.doc().myRole, "commenter") && !failed()

  // Open comments on a selection are highlighted in the text, by the editor or the reader.
  const comments = useQuery(() => commentsQuery(props.docId))
  // Not read while pending: that would take the document off the screen until they are in.
  const loadedComments = () => (comments.isPending ? undefined : comments.data)
  const anchors = () =>
    (loadedComments() ?? []).flatMap((comment) => {
      if (comment.parentCommentId !== null || comment.resolvedAt !== null) return []
      const range = anchorOf(comment.anchor)
      return range === null ? [] : [{ id: comment.id, from: range.from, to: range.to }]
    })
  const commentOnSelection = (current: Editor | undefined): boolean => {
    if (current === undefined || !canComment()) return false
    const { from, to, empty } = current.state.selection
    if (empty) {
      toast({ title: t`Select the text to comment on first.` })
      return true
    }
    const quote = current.state.doc.textBetween(from, to, " ").slice(0, 500)
    // What is typed from here on is the comment, not a new text for the selection.
    holdTyping(t`Comment on the selected text`)
    // Loaded with the editor's text already, so this resolves at once.
    void import("@audit/web-core/editor/comments-anchor").then(({ anchorFor }) => {
      const anchor = anchorFor(current, from, to)
      if (anchor === null) return releaseTyping()
      setPendingComment({ docId: props.docId, ...anchor, quote })
      props.actions.showSideView("comments")
    })
    return true
  }
  // A click on commented text shows its comment; the comments list is the way there by keyboard.
  const showComment = (event: MouseEvent) => {
    const mark =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>("[data-comment-id]")
        : null
    const id = mark?.dataset["commentId"]
    if (id === undefined) return
    setShownComment(id)
    props.actions.showSideView("comments")
  }

  // Read, Edit or Source, as the tab keeps it; the workspace or the person turning source mode
  // off brings every source tab back to live preview.
  const tabs = fromStore(docTabs)
  const session = useQuery(() => sessionQuery)
  const me = () => session.data ?? props.me
  const sourceAllowed = () => sourceModeAvailable(me())
  createEffect(() => {
    if (!sourceAllowed()) clearTabSources()
  })
  const view = (): DocView =>
    viewOf(
      tabs().tabs.find((tab) => tab.id === props.docId),
      canWrite(),
      sourceAllowed(),
    )
  const views = (): ReadonlyArray<DocView> =>
    canWrite() ? ["read", "edit", ...(sourceAllowed() ? (["source"] as const) : [])] : ["read"]
  /** Where the reader is, as a share of the text's height: kept across a change of view. */
  const place = () =>
    scroller === undefined || scroller.scrollHeight <= scroller.clientHeight
      ? 0
      : scroller.scrollTop / (scroller.scrollHeight - scroller.clientHeight)
  const [placeAtSwitch, setPlaceAtSwitch] = createSignal(0)
  const switchView = (next: DocView) => {
    const at = place()
    setPlaceAtSwitch(at)
    setTabView(props.docId, next)
    if (next === "source") return
    // The source view restores the place itself once CodeMirror has loaded.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (scroller !== undefined)
          scroller.scrollTop = at * (scroller.scrollHeight - scroller.clientHeight)
      }),
    )
  }
  const [keptSource, setKeptSource] = createSignal(unsavedSourceOf(props.docId) !== null)
  onCleanup(subscribeUnsavedSource(() => setKeptSource(unsavedSourceOf(props.docId) !== null)))
  // New, resolved and deleted comments change the highlights.
  createEffect(
    on(loadedComments, () => {
      const current = editor()
      if (current !== undefined && !current.isDestroyed)
        current.view.dispatch(current.state.tr.setMeta("commentAnchors", true))
    }),
  )
  // Source mode replaces the editor: nothing may keep reading the one that is gone.
  createEffect(
    on(view, (current) => {
      if (current !== "source") return
      setEditor(undefined)
      props.onEditor(undefined)
    }),
  )
  const projectOf = () => {
    const projectId = live.doc().projectId
    return projectId === null || props.projectSlug === null
      ? null
      : { id: projectId, slug: props.projectSlug }
  }
  const user: CollabUser = { name: props.me.displayName, color: caretColour(props.me.userId) }
  const [people, setPeople] = createSignal<ReadonlyArray<CollabUser>>([])
  const others = () => {
    const list = [...people()]
    const self = list.findIndex((person) => person.name === user.name)
    if (self !== -1) list.splice(self, 1)
    return list
  }

  const [editor, setEditor] = createSignal<Editor>()
  const [surface, setSurface] = createSignal<HTMLElement>()
  const [stats, setStats] = createSignal<TextStats>({ words: 0, characters: 0 })
  let titleInput: HTMLTextAreaElement | undefined
  // A long title wraps: the field grows to its lines, and again when the pane's width changes. A
  // browser that sizes it to its content does so without the page being laid out for it; others
  // measure it (each measure laid out a long doc's whole text again).
  const sizesItself = CSS.supports("field-sizing", "content")
  const fitTitle = () => {
    if (titleInput === undefined || sizesItself) return
    titleInput.style.height = "auto"
    titleInput.style.height = `${titleInput.scrollHeight}px`
  }
  let titleWidth = 0
  const titleResize = new ResizeObserver(([entry]) => {
    // Only a new width rewraps; the height this sets must not call it again.
    if (entry === undefined || entry.contentRect.width === titleWidth) return
    titleWidth = entry.contentRect.width
    fitTitle()
  })
  onCleanup(() => titleResize.disconnect())
  let scroller: HTMLDivElement | undefined
  let statsTimer: ReturnType<typeof setTimeout> | undefined
  // Counted from the editor while editing, from the drawn text while reading; source mode counts
  // its own (`onStats`).
  const measure = () => {
    clearTimeout(statsTimer)
    statsTimer = setTimeout(() => {
      if (view() === "source") return
      const current = editor()
      setStats(
        current !== undefined
          ? docStats(current.state.doc)
          : textStats(surface()?.textContent ?? ""),
      )
      props.onChange()
    }, 200)
  }
  onCleanup(() => {
    clearTimeout(statsTimer)
    props.onEditor(undefined)
    props.onSurface(undefined)
  })

  // The title follows renames from elsewhere unless the person is typing in it.
  createEffect(
    on(
      () => live.doc().title,
      (title) => {
        if (titleInput !== undefined && document.activeElement !== titleInput) {
          titleInput.value = title
          fitTitle()
        }
      },
    ),
  )

  const commitTitle = () => {
    if (titleInput === undefined) return
    const title = titleInput.value.replace(/\s+/g, " ").trim()
    if (title === "") titleInput.value = live.doc().title
    else if (title !== live.doc().title) props.actions.rename(title)
  }

  const focusText = (): boolean => {
    const current = editor()
    if (current?.isEditable === true) {
      // At once: TipTap's own focus waits a frame, and letters typed until then stay in the title.
      current.view.focus()
      current.commands.setTextSelection(0)
      return true
    }
    // A writer's editor may still be loading or becoming editable: the request waits for it.
    if (canWrite() && !props.reading()) return false
    if (current !== undefined) current.view.dom.focus()
    else if (scroller !== undefined) scroller.focus()
    else return false
    return true
  }

  onCleanup(
    listenPaneCommands(props.docId, (command) => {
      if (command === "title") {
        if (titleInput === undefined) return false
        titleInput.focus()
        titleInput.select()
        return true
      }
      if (command === "focus") return focusText()
      return false
    }),
  )

  // A new doc from a template is filled once its shared text is in, then the address forgets it.
  createEffect(() => {
    const template = props.template?.()
    const current = editor()
    if (template === undefined || current === undefined || !synced()) return
    void import("@audit/web-core/docs/doc-editor").then(({ applyDocTemplate }) => {
      applyDocTemplate(current, template, () => ({
        ...clockVars(new Date(), props.me.timezone),
        title: live.doc().title,
        user: props.me.displayName,
      }))
      props.onTemplateApplied?.()
    })
  })

  // `?heading=` and `?anchor=` scroll to their heading once the text is drawn.
  createEffect(() => {
    const heading = props.heading?.()
    const drawn = surface()
    if (heading === undefined || drawn === undefined || !synced()) return
    let frame = 0
    const show = () => {
      frame = requestAnimationFrame(() => {
        const target = findHeading(drawn, heading)
        // Not on the screen in this frame: the editor just took the saved text's place, or the
        // page is still loading. Scrolled now, it would count as shown and stay out of view.
        if (target !== undefined && target.getClientRects().length === 0) return show()
        if (target !== undefined) {
          target.scrollIntoView({ block: "start" })
          const scroller = target.closest("[data-doc-scroll]")
          if (scroller !== null)
            holdPlace(
              target,
              target.getBoundingClientRect().top - scroller.getBoundingClientRect().top,
            )
        }
        props.onHeadingShown?.()
      })
    }
    show()
    onCleanup(() => cancelAnimationFrame(frame))
  })

  // A press below the text writes at its end, on a new line when it ends in a block (an embed).
  const writeBelow = (event: MouseEvent) => {
    const current = editor()
    if (current?.isEditable !== true || event.button !== 0) return
    if (!(event.target instanceof Element) || event.target.closest(".ProseMirror") !== null) return
    if (event.clientY < current.view.dom.getBoundingClientRect().bottom) return
    event.preventDefault()
    const last = current.state.doc.lastChild
    const chain = current.chain()
    if (last !== null && !last.isTextblock)
      chain.insertContentAt(current.state.doc.content.size, { type: "paragraph" })
    chain.focus("end").run()
  }

  return (
    <>
      <PaneBar
        props={props}
        doc={live.doc()}
        people={others()}
        onWarmEditor={preloadEditor}
        editor={view() === "source" ? undefined : editor()}
        onComment={
          canComment() && editor() !== undefined && view() !== "source"
            ? () => commentOnSelection(editor())
            : undefined
        }
      />
      <div
        ref={(element) => {
          scroller = element
          // A pointer convenience only: the keyboard reaches the end with Ctrl/⌘ End.
          element.addEventListener("mousedown", writeBelow)
          element.addEventListener("click", showComment)
        }}
        class="min-h-0 flex-1 overflow-y-auto outline-none short:flex-none short:overflow-visible"
        tabIndex={-1}
        data-doc-scroll=""
      >
        <article class="mx-auto flex min-h-full w-full max-w-prose flex-col px-6 pt-6 pb-24 md:px-10">
          <Show when={live.doc().path.length > 0}>
            <p class="mb-1 truncate text-sm text-fg-subtle" dir="auto">
              {live
                .doc()
                .path.map((crumb) => crumb.title ?? "…")
                .join(" / ")}
            </p>
          </Show>
          {/* The title is a field, which is no heading: the page's h1 says it for screen readers. */}
          <h1 class="sr-only" dir="auto">
            {live.doc().title || t`Untitled`}
          </h1>
          <textarea
            ref={(element) => {
              titleInput = element
              element.value = live.doc().title
              if (!sizesItself) titleResize.observe(element)
            }}
            aria-label={t`Doc title`}
            readOnly={!canWrite()}
            dir="auto"
            rows={1}
            class="mb-2 w-full resize-none overflow-hidden bg-transparent text-3xl font-semibold text-balance break-words text-fg-strong outline-none field-sizing-content placeholder:text-fg-placeholder focus-visible:outline-none"
            placeholder={t`Untitled`}
            // A title is one line: a pasted line break becomes a space.
            onInput={(event) => {
              const field = event.currentTarget
              if (field.value.includes("\n")) field.value = field.value.replace(/\s*\n\s*/g, " ")
              fitTitle()
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault()
                commitTitle()
                focusText()
              } else if (event.key === "Escape") {
                event.currentTarget.value = live.doc().title
                event.currentTarget.blur()
              }
            }}
            onBlur={commitTitle}
          />
          <DocPropertiesPanel
            doc={live.doc()}
            canWrite={canWrite()}
            reviewer={props.me.permissions.workspace.includes("access.override")}
          />
          <Show when={live.doc().dailyDate}>{(date) => <DailyNotePanel date={date()} />}</Show>
          <Show when={failed()}>
            <p class="mb-4 rounded-lg bg-danger-tint px-3 py-2 text-sm text-danger" role="alert">
              {t`You can no longer open this doc.`}
            </p>
          </Show>
          <Show when={view() !== "source" && keptSource()}>
            <Suspense>
              <UnsavedSourceNotice docId={props.docId} ydoc={connection.ydoc} />
            </Suspense>
          </Show>
          <Show
            when={view() !== "source"}
            fallback={
              <Show when={synced()} fallback={<SkeletonText lines={6} />}>
                <Suspense fallback={<SkeletonText lines={6} />}>
                  <SourceView
                    docId={props.docId}
                    docTitle={() => live.doc().title}
                    ydoc={connection.ydoc}
                    writable={canWrite()}
                    vimKeys={vimKeysEnabled(me())}
                    place={placeAtSwitch()}
                    onStats={setStats}
                  />
                </Suspense>
              </Show>
            }
          >
            <DocText
              docId={props.docId}
              title={live.doc().title}
              ydoc={connection.ydoc}
              provider={provider}
              user={user}
              synced={synced}
              canWrite={canWrite()}
              canComment={canComment()}
              reading={props.reading()}
              project={projectOf()}
              foldKey={`fold:${props.me.userId}:${props.docId}`}
              upload={(file) => uploadFile(file, props.docId)}
              createDoc={props.actions.createDoc}
              onEditor={(ready) => {
                setEditor(ready)
                props.onEditor(ready)
              }}
              onSurface={(element) => {
                setSurface(element)
                props.onSurface(element)
                measure()
              }}
              onChange={measure}
              onPresence={setPeople}
              anchors={anchors}
              onCommentKey={commentOnSelection}
            />
          </Show>
        </article>
      </div>
      <StatusBar
        docId={props.docId}
        view={view()}
        views={views()}
        onView={switchView}
        sync={sync()}
        stats={stats()}
      />
    </>
  )
}
