import {
  lazy,
  Suspense,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ChangeEvent,
} from "react"
import type { HocuspocusProvider } from "@hocuspocus/provider"
import { EditorContent, useEditor, useEditorState } from "@tiptap/react"
import { Trans, useLingui } from "@lingui/react/macro"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import * as Y from "yjs"
import type { Editor, JSONContent, Range } from "@tiptap/core"
import type { DocId, EntityId, TaskId } from "@audit/domain/ids"
import type { ResourceRole } from "@audit/domain/roles"
import { Button } from "@audit/ui/button.tsx"
import { Input } from "@audit/ui/input.tsx"
import { Label } from "@audit/ui/label.tsx"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@audit/ui/dialog.tsx"
import { callApi } from "@audit/web-core/api"
import { projectsQuery } from "@audit/web-core/queries"
import { uploadFile } from "@audit/web-core/upload"
import { collabExtensions } from "./editor-extensions.ts"
import type { TextSurface } from "@audit/web-core/docs/text-surface"
import { UnsavedSourceNotice } from "./unsaved-source.tsx"
import { SlashCommand, type SlashState } from "@audit/web-core/editor/slash"
import { docSlashItems } from "@audit/web-core/editor/slash-items"
import { componentSlashItems } from "../extensions/slash-items.ts"
import { SlashMenu } from "./slash-menu.tsx"
import {
  anchorFor,
  CommentHighlight,
  type AnchorRange,
} from "@audit/web-core/editor/comments-anchor"
import { findTemplate } from "@audit/editor/templates"
import { applyTemplateVars, type TemplateVars } from "@audit/editor/template-vars"
import { MentionShortcuts } from "@audit/web-core/editor/mention-shortcuts"
import { MentionPickerMenu, useMentionPicker } from "../mentions/mention-picker-menu.tsx"
import { useWikilinkPicker, WikilinkPickerMenu } from "../mentions/wikilink-picker-menu.tsx"
import { TagInput } from "@audit/web-core/editor/tag-input"
import { TagPickerMenu, useTagPicker } from "../tags/tag-picker.tsx"
import { WikilinkScopeContext } from "../mentions/wikilink-scope.ts"
import { EmbedPicker } from "@audit/web-core/editor/embed-picker"
import { EmbedScope } from "./embed.tsx"
import { WikilinkInput } from "@audit/web-core/docs/wikilink-query"
import { anchorsQuery, docQuery, entityRefQuery } from "@audit/web-core/docs/queries"
import { insertBlock } from "@audit/web-core/editor/insert-block"
import { LivePreview } from "@audit/web-core/editor/live-preview"
import { selectionDoc } from "@audit/web-core/editor/markdown-clipboard"
import { Folding } from "@audit/web-core/editor/folding"
import { syncState, type SyncState } from "@audit/web-core/docs/sync-state"
import {
  closeLiveDoc,
  openLiveDoc,
  setLiveDocTitle,
  type LiveDoc,
} from "@audit/web-core/docs/live-docs"
import { useOnline } from "../../lib/connection.ts"
import { ObsidianKeys } from "@audit/web-core/editor/obsidian-keys"
import { FindReplace } from "@audit/web-core/editor/find-replace"
import {
  useLinkNavigation,
  useCopyMarkdown,
  useRestrictedClipboard,
} from "../editor/editor-hooks.ts"

export interface CollabUser {
  readonly name: string
  readonly color: string
}

/** Viewers and commenters only ever see the document; the server enforces this too. */
const canWrite = (role: ResourceRole) => role === "manager" || role === "editor"

/**
 * Takes the live copy of one doc while the editor shows it (`live-docs.ts`): one this tab kept
 * with waiting edits, or a new connection. Leaving keeps it while edits wait for the server.
 */
const useLiveDoc = (docId: DocId, onFailed: () => void, onUnsaved: () => void): LiveDoc | null => {
  const [live, setLive] = useState<LiveDoc | null>(null)
  useEffect(() => {
    const handlers = { onFailed, onUnsaved }
    const doc = openLiveDoc(docId, handlers)
    setLive(doc)
    return () => closeLiveDoc(doc, handlers)
    // The callbacks only set this editor's state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId])
  return live
}

interface DocEditorProps {
  readonly docId: DocId
  readonly parentId: EntityId
  readonly projectId: string | null
  readonly role: ResourceRole
  readonly user: CollabUser
  readonly comments: ReadonlyArray<AnchorRange>
  readonly onSelectionComment?: (
    anchor: { readonly from: string; readonly to: string },
    quote: string,
  ) => void
  readonly template?: string | undefined
  /** Called once the template was applied or found not to apply (the doc has content). */
  readonly onTemplateDone?: (() => void) | undefined
  /** Values for the template's variables (`{{date}}`, `{{title}}`…), read when it is applied. */
  readonly templateVars?: (() => TemplateVars) | undefined
  /** Lets the surrounding page act on the live editor (AI insert, selection reads). */
  readonly editorRef?: { current: Editor | null } | undefined
  /** Reports the live co-editors (awareness states) so the page can show presence. */
  readonly onPresence?: ((users: ReadonlyArray<CollabUser>) => void) | undefined
  /** Reports the live editor once created, or `null` when it is torn down. */
  readonly onEditor?: ((editor: Editor | null) => void) | undefined
  /** Reports the connection to the shared document as it changes. */
  readonly onSync?: ((state: SyncState) => void) | undefined
  /** Reading mode: the editor is read-only and uses the reading typography. */
  readonly reading?: boolean | undefined
  /** Where this reader's fold state for this doc is kept (localStorage); never in the doc. */
  readonly foldKey?: string | undefined
  /** Source mode: the doc's Markdown in CodeMirror instead of live preview. */
  readonly source?:
    | {
        readonly docTitle: string
        readonly vimKeys: boolean
        /** Set to the source editor while it is shown (Copy as Markdown, AI actions). */
        readonly surfaceRef?: { current: TextSurface | null }
      }
    | undefined
}

/** CodeMirror loads only when someone opens source mode. */
const SourceEditor = lazy(() => import("./source/source-editor.tsx"))

/** The live editor. Mounted only after its provider exists so the editor never starts empty. */
export const DocEditor = (props: DocEditorProps) => {
  const [failed, setFailed] = useState(false)
  const [unsaved, setUnsaved] = useState(false)
  const live = useLiveDoc(
    props.docId,
    () => setFailed(true),
    () => setUnsaved(true),
  )
  const report = useEffectEvent((state: SyncState) => props.onSync?.(state))
  const online = useOnline()
  const title = useQuery(docQuery(props.docId)).data?.title
  useEffect(() => {
    if (live !== null && title !== undefined) setLiveDocTitle(live.docId, title)
  }, [live, title])
  useEffect(() => {
    if (live === null) return
    const { provider } = live
    let disconnected = false
    const update = () => {
      report(
        syncState({
          unsaved,
          online: online && !disconnected,
          synced: provider.isSynced,
          pending: provider.hasUnsyncedChanges,
        }),
      )
    }
    const onStatus = ({ status }: { status: string }) => {
      disconnected = status === "disconnected"
      update()
    }
    update()
    provider.on("status", onStatus)
    provider.on("synced", update)
    provider.on("unsyncedChanges", update)
    return () => {
      provider.off("status", onStatus)
      provider.off("synced", update)
      provider.off("unsyncedChanges", update)
    }
  }, [live, unsaved, online])
  if (failed)
    return (
      <p role="alert" className="text-danger text-sm">
        <Trans>You cannot open this document.</Trans>
      </p>
    )
  if (live === null) return <div className="text-fg-muted p-4 text-sm">…</div>
  return (
    <>
      {unsaved && (
        <p role="alert" className="text-danger text-sm">
          <Trans>Your latest changes were not saved.</Trans>
        </p>
      )}
      {props.source === undefined && <UnsavedSourceNotice docId={props.docId} ydoc={live.ydoc} />}
      {props.source !== undefined ? (
        <Suspense fallback={<div className="text-fg-muted p-4 text-sm">…</div>}>
          <SourceEditor
            docId={props.docId}
            docTitle={props.source.docTitle}
            ydoc={live.ydoc}
            provider={live.provider}
            writable={canWrite(props.role)}
            vimKeys={props.source.vimKeys}
            surfaceRef={props.source.surfaceRef}
            user={props.user}
          />
        </Suspense>
      ) : (
        <LiveEditor {...props} ydoc={live.ydoc} provider={live.provider} />
      )}
    </>
  )
}

/**
 * Why the document is read-only for someone who cannot edit it: they can only comment, or only read.
 */
export const ReadOnlyNotice = ({
  role,
  canEdit,
}: {
  readonly role: ResourceRole
  readonly canEdit: boolean
}) =>
  // A writer in reading mode needs no notice: the status bar says Read, as in Obsidian.
  canEdit ? null : (
    <output className="bg-recessed mb-3 block rounded-md p-2 text-sm">
      {role === "commenter" ? (
        <Trans>You can comment on this document but not edit it.</Trans>
      ) : (
        <Trans>You can read this document. Ask an editor to change it.</Trans>
      )}
    </output>
  )

const LiveEditor = (
  props: DocEditorProps & { readonly ydoc: Y.Doc; readonly provider: HocuspocusProvider },
) => {
  const { t } = useLingui()
  // A doc kept from an earlier visit already passed its handshake.
  const [scope, setScope] = useState(props.provider.authorizedScope)
  const [slash, setSlash] = useState<SlashState | null>(null)
  const [taskDialog, setTaskDialog] = useState<{ range: Range } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const fileInput = useRef<HTMLInputElement | null>(null)
  const imageInput = useRef<HTMLInputElement | null>(null)
  const pendingFile = useRef<{ range: Range; accept: "image" | "file" } | null>(null)
  const internalEditorRef = useRef<Editor | null>(null)
  const editorRef = props.editorRef ?? internalEditorRef
  const { provider, ydoc, docId, role, user, onEditor, onPresence } = props
  const editable = canWrite(role) && scope !== "readonly"
  const writable = editable && props.reading !== true

  useEffect(() => {
    const onAuth = ({ scope: next }: { scope: "read-write" | "readonly" }) => setScope(next)
    provider.on("authenticated", onAuth)
    return () => {
      provider.off("authenticated", onAuth)
    }
  }, [provider])

  const insertFile = async (editor: Editor, range: Range, file: File, accept: "image" | "file") => {
    try {
      const ref = await uploadFile(file, docId)
      insertBlock(
        editor,
        range,
        accept === "image" || ref.mime.startsWith("image/")
          ? { type: "image", attrs: { src: ref.url, alt: ref.name } }
          : { type: "fileAttachment", attrs: { fileId: ref.id, name: ref.name, size: ref.size } },
      )
      setError(null)
    } catch {
      setError(t`The file could not be uploaded.`)
    }
  }

  const picker = useMentionPicker()
  const tags = useTagPicker()
  const docTitle = useQuery(docQuery(docId)).data?.title ?? ""
  const createDoc = async (title: string) => {
    const doc = await callApi((api) =>
      api.docs.create({ payload: { parentId: props.parentId, title } }),
    )
    return { id: doc.id, title: doc.title }
  }
  const wikilink = useWikilinkPicker({
    docId,
    docTitle,
    editor: () => editorRef.current,
    onCreateDoc: createDoc,
  })
  const embed = useWikilinkPicker({
    docId,
    docTitle,
    editor: () => editorRef.current,
    onCreateDoc: createDoc,
    picker: EmbedPicker,
    files: true,
  })
  const links = useLinkNavigation()
  const queryClient = useQueryClient()
  const copyMarkdown = useCopyMarkdown()
  const restrictedClipboard = useRestrictedClipboard()
  const editor = useEditor(
    {
      extensions: [
        ...collabExtensions(ydoc, provider, user),
        restrictedClipboard,
        picker.extension,
        wikilink.extension,
        tags.extension,
        TagInput,
        embed.extension,
        WikilinkInput,
        MentionShortcuts,
        links,
        LivePreview.configure({
          docId,
          loadAnchors: (target) => queryClient.fetchQuery(anchorsQuery(target as DocId)),
          // As portable export names targets: tasks by key; hidden or deleted ones not at all.
          loadTitle: async (target) => {
            const ref = await queryClient.fetchQuery(entityRefQuery(target as EntityId))
            if (ref === null || ref.restricted || ref.deleted) return null
            return (ref.type === "task" ? (ref.key ?? ref.title) : ref.title) ?? null
          },
        }),
        SlashCommand.configure({
          onState: setSlash,
        }),
        CommentHighlight.configure({ getAnchors: () => props.comments }),
        Folding.configure({ storageKey: props.foldKey ?? null }),
        ObsidianKeys,
        FindReplace,
      ],
      editable: writable && provider.isSynced,
      editorProps: {
        attributes: {
          class: "rich-text doc-text min-h-[50vh] focus:outline-none",
          "aria-label": t`Document content`,
          role: "textbox",
          "aria-multiline": "true",
        },
        handlePaste: (_view, event) => {
          const files = [...(event.clipboardData?.files ?? [])]
          if (files.length === 0 || editorRef.current === null) return false
          event.preventDefault()
          const range = editorRef.current.state.selection
          for (const file of files) {
            void insertFile(editorRef.current, range, file, "file")
          }
          return true
        },
        handleDrop: (view, event) => {
          const files = [...(event.dataTransfer?.files ?? [])]
          if (files.length === 0 || editorRef.current === null) return false
          event.preventDefault()
          const at = view.posAtCoords({ left: event.clientX, top: event.clientY })
          const range = {
            from: at?.pos ?? editorRef.current.state.selection.from,
            to: at?.pos ?? editorRef.current.state.selection.from,
          }
          for (const file of files) {
            void insertFile(editorRef.current, range, file, "file")
          }
          return true
        },
      },
      onCreate: ({ editor: created }) => {
        editorRef.current = created
      },
    },
    [ydoc, provider],
  )

  useEffect(() => {
    onEditor?.(editor)
    return () => onEditor?.(null)
  }, [editor, onEditor])

  const report = useEffectEvent((users: ReadonlyArray<CollabUser>) => onPresence?.(users))
  useEffect(() => {
    const awareness = provider.awareness
    if (awareness === null) return
    const publish = () => {
      const users: CollabUser[] = []
      for (const state of awareness.getStates().values()) {
        const raw: unknown = state.user
        if (
          typeof raw === "object" &&
          raw !== null &&
          "name" in raw &&
          "color" in raw &&
          typeof raw.name === "string" &&
          typeof raw.color === "string"
        ) {
          users.push({ name: raw.name, color: raw.color })
        }
      }
      report(users)
    }
    publish()
    awareness.on("change", publish)
    return () => {
      awareness.off("change", publish)
    }
  }, [provider])
  // Rebuilt after each render so titles follow the active language; the actions touch refs, so the
  // list is built here rather than during render.
  useEffect(() => {
    if (!editor) return
    const items = docSlashItems(
      {
        pickImage: (range) => {
          pendingFile.current = { range, accept: "image" }
          imageInput.current?.click()
        },
        pickFile: (range) => {
          pendingFile.current = { range, accept: "file" }
          fileInput.current?.click()
        },
        embedTask: (range) => setTaskDialog({ range }),
      },
      componentSlashItems(),
    )
    Object.assign(editor.storage.slashCommand, { items })
  })

  // Edits made before the first sync carry only this tab's Yjs id, which the server reads as a
  // copy from before compaction and refuses; stay read-only until the document has loaded.
  const [syncedProvider, setSyncedProvider] = useState<typeof provider | null>(null)
  const synced = provider.isSynced || syncedProvider === provider
  useEffect(() => {
    const mark = () => setSyncedProvider(provider)
    if (provider.isSynced) mark()
    provider.on("synced", mark)
    return () => {
      provider.off("synced", mark)
    }
  }, [provider])

  useEffect(() => {
    editor?.setEditable(writable && synced)
  }, [editor, writable, synced])

  const appliedTemplate = useRef(false)
  // Read when the template is applied, so the variables carry the values of that moment.
  const readTemplateVars = useEffectEvent(() => props.templateVars?.() ?? {})
  const templateDone = useEffectEvent(() => props.onTemplateDone?.())
  useEffect(() => {
    if (editor === null || props.template === undefined || !writable) return
    const seed = () => {
      if (appliedTemplate.current) return
      appliedTemplate.current = true
      const found = editor.isEmpty ? findTemplate(props.template ?? "") : undefined
      if (found !== undefined)
        editor.commands.setContent(
          applyTemplateVars(found.content, readTemplateVars()) as JSONContent,
        )
      // Once applied (or not needed) the hint leaves the address, so a reload or a shared link
      // never offers it again.
      templateDone()
    }
    if (provider.isSynced) seed()
    provider.on("synced", seed)
    return () => {
      provider.off("synced", seed)
    }
  }, [editor, writable, provider, props.template])

  const selectionState = useEditorState({
    editor,
    selector: ({ editor: current }) => {
      if (current === null) return null
      const { from, to } = current.state.selection
      return { from, to, empty: from === to }
    },
  })

  const pickFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0]
    const pending = pendingFile.current
    event.currentTarget.value = ""
    pendingFile.current = null
    if (file === undefined || pending === null || editor === null) return
    void insertFile(editor, pending.range, file, pending.accept)
  }

  return (
    <div className="relative">
      {!writable && <ReadOnlyNotice role={role} canEdit={editable} />}
      {error !== null && (
        <p role="alert" className="text-danger text-sm">
          {error}
        </p>
      )}
      <input
        ref={fileInput}
        type="file"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={pickFile}
      />
      <input
        ref={imageInput}
        type="file"
        accept="image/*"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={pickFile}
      />
      <WikilinkScopeContext value={{ docId, canResolve: writable }}>
        <EmbedScope docId={docId}>
          <EditorContent editor={editor} />
        </EmbedScope>
      </WikilinkScopeContext>
      {slash !== null && <SlashMenu state={slash} />}
      <MentionPickerMenu picker={picker} />
      <WikilinkPickerMenu picker={wikilink} />
      <WikilinkPickerMenu picker={embed} />
      <TagPickerMenu picker={tags} />
      {selectionState !== null && !selectionState.empty && (
        <div className="mt-2 flex flex-wrap gap-2">
          {props.onSelectionComment && (
            <Button
              size="sm"
              onClick={() => {
                if (editor === null) return
                const { from, to } = editor.state.selection
                const quote = editor.state.doc.textBetween(from, to, " ")
                const anchor = anchorFor(editor, from, to)
                if (anchor !== null) props.onSelectionComment?.(anchor, quote)
              }}
            >
              <Trans>Comment on selection</Trans>
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              if (editor !== null) void copyMarkdown(selectionDoc(editor.state))
            }}
          >
            <Trans>Copy as Markdown</Trans>
          </Button>
        </div>
      )}
      <TaskEmbedDialog
        open={taskDialog !== null}
        onClose={() => setTaskDialog(null)}
        projectId={props.projectId}
        onPick={(taskId) => {
          const pending = taskDialog
          setTaskDialog(null)
          if (pending === null || editor === null) return
          insertBlock(editor, pending.range, { type: "taskEmbed", attrs: { taskId } })
        }}
      />
    </div>
  )
}

/** Asks for a task key such as `OPS-42` and resolves it to a task id. */
const TaskEmbedDialog = ({
  open,
  onClose,
  projectId,
  onPick,
}: {
  readonly open: boolean
  readonly onClose: () => void
  readonly projectId: string | null
  readonly onPick: (taskId: TaskId) => void
}) => {
  const { t } = useLingui()
  const [key, setKey] = useState("")
  const [error, setError] = useState<string | null>(null)
  const projects = useQuery(projectsQuery)

  const submit = async () => {
    const [projectKey, rawNumber] = key.trim().toUpperCase().split("-")
    const number = Number(rawNumber)
    const project = (projects.data ?? []).find((item) =>
      projectId === null ? item.key === projectKey : item.id === projectId,
    )
    if (project === undefined || !Number.isInteger(number)) {
      setError(t`No task matches that key.`)
      return
    }
    try {
      const task = await callApi((api) =>
        api.tasks.byNumber({ params: { projectId: project.id, number } }),
      )
      onPick(task.id)
      setKey("")
      setError(null)
    } catch {
      setError(t`No task matches that key.`)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            <Trans>Embed a task</Trans>
          </DialogTitle>
        </DialogHeader>
        <Label htmlFor="embed-task-key">
          <Trans>Task key</Trans>
        </Label>
        <Input
          id="embed-task-key"
          value={key}
          placeholder="OPS-42"
          onChange={(event) => setKey(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") void submit()
          }}
        />
        {error !== null && (
          <p role="alert" className="text-danger text-sm">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button onClick={() => void submit()}>
            <Trans>Embed</Trans>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
