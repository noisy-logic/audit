/**
 * The one editor implementation behind the three ways to use it (`RichTextEditor`, `Composer`,
 * `CollabEditor`). A variant picks the extension set:
 * - `rich`: a saved value (task description, comment): every block, pickers, live preview, find;
 * - `compact`: the chat composer's subset, Enter left to the caller (it sends);
 * - `collab`: a live doc on a Yjs document, with shared history, carets and component blocks.
 * Around the text it draws the `/` menu, the `@`, `[[`, `![[` and `#` pickers, the bubble toolbar
 * and the find bar, and takes files pasted, dropped or picked when it is given an upload.
 */
import type { FileRef } from "@audit/domain/files/schema"
import type { RichDoc } from "@audit/domain/tasks/schema"
import type { DocId, EntityId } from "@audit/domain/ids"
import { cx } from "@audit/kit/recipes.ts"
import { Spinner } from "@audit/kit/spinner"
import { CHAT_INPUT_RULES } from "@audit/web-core/editor/extensions"
import { chatSlashItems, insertUploadedFile } from "@audit/web-core/chat/composer"
import { ChatNewline } from "@audit/web-core/editor/chat-newline"
import { anchorsQuery, entityRefQuery } from "@audit/web-core/docs/queries"
import { WikilinkInput } from "@audit/web-core/docs/wikilink-query"
import { AttachmentCaret } from "@audit/web-core/editor/attachment-caret"
import { CodeHighlight } from "@audit/web-core/editor/code-highlight-plugin"
import { createComponentBlocks } from "@audit/web-core/editor/component-blocks"
import { currentBlockHost } from "@audit/web-core/editor/component-host"
import type { CollabUser } from "@audit/web-core/editor/collab-extensions"
import { createEditorExtensions } from "@audit/web-core/editor/extensions"
import { FindReplace } from "@audit/web-core/editor/find-replace"
import { CalloutBlank } from "@audit/web-core/editor/callout-blank"
import { Folding } from "@audit/web-core/editor/folding"
import { focusEditor, focusEnd } from "@audit/web-core/editor/focus-editor"
import { insertBlock } from "@audit/web-core/editor/insert-block"
import { LinkNavigation } from "@audit/web-core/editor/link-navigation"
import { LivePreview } from "@audit/web-core/editor/live-preview"
import { ObsidianKeys } from "@audit/web-core/editor/obsidian-keys"
import { refLabel } from "@audit/web-core/editor/picker-rows"
import { RestrictedClipboard } from "@audit/web-core/editor/restricted-clipboard"
import { SlashCommand, type SlashItem, type SlashState } from "@audit/web-core/editor/slash"
import { docSlashItems, featureSlashItems } from "@audit/web-core/editor/slash-items"
import { TagInput } from "@audit/web-core/editor/tag-input"
import { featureSlashCommands } from "@audit/web-core/extensions/slash-commands"
import { openContext, trackTextField } from "@audit/web-core/extensions/open-context"
import { emptyDoc } from "@audit/web-core/tasks/rich-text"
import { toast } from "@audit/web-core/toast"
import type { HocuspocusProvider } from "@hocuspocus/provider"
import { t } from "@lingui/core/macro"
import { useQueryClient } from "@tanstack/solid-query"
import { useNavigate } from "@tanstack/solid-router"
import {
  Extension,
  Node,
  type AnyExtension,
  type Editor,
  type JSONContent,
  type Range,
} from "@tiptap/core"
import { Placeholder, UndoRedo } from "@tiptap/extensions"
import {
  createEffect,
  createSignal,
  getOwner,
  onCleanup,
  onMount,
  runWithOwner,
  Show,
  Suspense,
  untrack,
  type JSX,
} from "solid-js"
import type * as Y from "yjs"
import { editorTarget } from "../components/component-actions.tsx"
import { fromStore } from "../lib/reactive.ts"
import { createEditor, editorOwners } from "./binding.ts"
import { EmbedScope } from "./blocks.tsx"
import { CaretScroll } from "./caret-scroll.ts"
import { CodeBar } from "./code-bar.ts"
import { RichTextScopeContext, type RichTextScope } from "./chips.tsx"
import { ChipMenu, DocRendererContext } from "./link-preview.tsx"
import { editorNodeViews } from "./node-views.tsx"
import {
  createHashPicker,
  createMentionPicker,
  createWikilinkPicker,
  SlashMenu,
} from "./pickers.tsx"
import { RichTextView } from "./rich-text-view.tsx"
import { TableMenu } from "./table-menu.tsx"
import { BubbleToolbar, FindBar, selectedImage } from "./toolbar.tsx"
import "./rich-text.css"

/** A live document and its connection, for the collaborative variant. */
export interface CollabSource {
  readonly ydoc: Y.Doc
  readonly provider: HocuspocusProvider
  readonly user: CollabUser
}

/** What the editor needs from the place it is used; every variant takes these. */
export interface EditorContext {
  /** The doc whose text this is (`[[#` lists its headings), or `null`. */
  readonly docId?: string | null
  readonly docTitle?: string
  /** The project around the text: its tasks read `#34` and `#` offers them by number. */
  readonly project?: { readonly id: string; readonly slug: string } | null
  /** The reader may write the doc: unresolved links offer to create theirs. */
  readonly canResolve?: boolean
  /** Uploads a pasted, dropped or picked file; without it the editor takes no files. */
  readonly upload?: (file: File) => Promise<FileRef>
  /** Creates a doc for the `[[` picker's "Create doc" row; without it the row is not offered. */
  readonly createDoc?: (title: string) => Promise<{ readonly id: string; readonly title: string }>
}

export type EditorVariant = "rich" | "compact" | "collab"

export interface EditorSurfaceProps extends EditorContext {
  readonly variant: EditorVariant
  /** The accessible name of the text. */
  readonly label: string
  readonly placeholder?: string
  /** Where the text starts (not for `collab`, whose text is the Yjs document's). */
  readonly content?: RichDoc | null
  /** The live document's schema around the shared one (`collab-extensions.ts`), for `collab`. */
  readonly collabSchema?: (base: ReadonlyArray<AnyExtension>) => ReadonlyArray<AnyExtension>
  readonly editable?: boolean
  /** Typing `#tag` makes a tag (descriptions, docs); off, `#` offers only the project's tasks. */
  readonly tags?: boolean
  /** Where this reader's folds of this text are kept (localStorage); `null`: for the session. */
  readonly foldKey?: string | null
  /** More extensions (comment highlights, a template's behaviour…). */
  readonly extensions?: ReadonlyArray<AnyExtension>
  /**
   * Keys the place handles (`Mod-Enter`, `Enter`, `Escape`), before the editor's own; they are
   * not called while a menu or picker is open, which owns the keys then. Return `true` when used.
   */
  readonly keys?: Readonly<Record<string, (editor: Editor) => boolean>>
  readonly autofocus?: boolean | "end"
  /** After every change of the text. */
  readonly onChange?: (editor: Editor) => void
  /** Once the editor exists; it is destroyed with the component. */
  readonly onReady?: (editor: Editor) => void
  /** Classes of the text element, after `rich-text`. */
  readonly class?: string
  /** Shown above the text, inside the frame (a fixed toolbar, a notice). */
  readonly header?: JSX.Element
  /** Hands over a way to open the file picker (the composer's Attach button); one picker per editor. */
  readonly filePicker?: (open: () => void) => void
  /**
   * What this text is, for components that write into the field last written in (`TextField`):
   * by default a doc for `collab`, a message for `compact` and `text` otherwise.
   */
  readonly field?: "doc" | "task" | "comment" | "message" | "text"
}

/** Blocks moved by their grip; the shared schema does not make them draggable itself. */
const DRAGGABLE: Readonly<Record<string, true>> = {
  taskEmbed: true,
  fileAttachment: true,
  embed: true,
}

/** Slash commands of the formula and diagram blocks, which v2.1.0 reached only by typing. */
const blockSlashItems = (): ReadonlyArray<SlashItem> => [
  {
    key: "math",
    title: t`Formula`,
    keywords: ["math", "tex", "latex", "$$"],
    run: (editor, range) =>
      editor
        .chain()
        .focus()
        .deleteRange(range)
        .insertContent({ type: "mathBlock", attrs: { latex: "" } })
        .run(),
  },
  {
    key: "mermaid",
    title: t`Diagram`,
    keywords: ["mermaid", "chart", "flow"],
    run: (editor, range) =>
      editor.chain().focus().deleteRange(range).setNode("codeBlock", { language: "mermaid" }).run(),
  },
]

/** A doc's text inside a link's preview. */
const renderPreview = (doc: unknown) => <RichTextView doc={doc} variant="compact" />

/** The editor with its menus. See the module comment. */
export const EditorSurface = (props: EditorSurfaceProps) => {
  const scope: RichTextScope = {
    get docId() {
      return props.docId ?? null
    },
    get within() {
      return props.project?.slug ?? null
    },
    get canResolve() {
      return props.canResolve === true
    },
  }
  return (
    <RichTextScopeContext.Provider value={scope}>
      <EmbedScope docId={props.docId ?? null}>
        <DocRendererContext.Provider value={renderPreview}>
          <Surface {...props} />
        </DocRendererContext.Provider>
      </EmbedScope>
    </RichTextScopeContext.Provider>
  )
}

const Surface = (props: EditorSurfaceProps) => {
  // Node views render under this owner, inside the scopes above.
  const owner = getOwner()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const variant = untrack(() => props.variant)
  const full = variant !== "compact"
  const [slash, setSlash] = createSignal<SlashState | null>(null)
  const [find, setFind] = createSignal<"find" | "replace" | null>(null)
  const [toolbarFocus, setToolbarFocus] = createSignal(0)
  const [uploading, setUploading] = createSignal(0)
  let editor: Editor | undefined
  let filePicker: HTMLInputElement | undefined
  let pendingFile: {
    range: Range | null
    accept: "image" | "file"
    /** The image the picture replaces: its address and where it was. */
    replace?: { readonly src: string; readonly pos: number }
  } | null = null

  const within = () => props.project?.slug ?? null
  const mention = createMentionPicker(within)
  const wikilink = createWikilinkPicker({
    kind: "link",
    editor: () => editor,
    docId: () => props.docId ?? null,
    docTitle: () => props.docTitle ?? "",
    within,
    ...(props.createDoc === undefined
      ? {}
      : { createDoc: (title: string) => props.createDoc!(title) }),
  })
  const embed = createWikilinkPicker({
    kind: "embed",
    editor: () => editor,
    docId: () => props.docId ?? null,
    docTitle: () => props.docTitle ?? "",
    within,
  })
  const hash = createHashPicker({
    tags: untrack(() => props.tags === true),
    projectId: () => props.project?.id ?? null,
  })

  /** Waits until a picture can be drawn: put in at once, it was an empty gap for as long as it loaded. */
  const loadPicture = (url: string) => {
    const loading = new Image()
    loading.src = url
    return loading.decode().catch(() => undefined)
  }

  /** Uploads `file` and shows it in the image that showed `replace.src`, keeping its alt text. */
  const replaceImage = async (
    file: File,
    replace: { readonly src: string; readonly pos: number },
  ) => {
    const upload = props.upload
    if (upload === undefined || editor === undefined) return
    setUploading((count) => count + 1)
    try {
      const ref = await upload(file)
      await loadPicture(ref.url)
      if (editor.isDestroyed) return
      // The text may have changed meanwhile (another writer): the image nearest to where it was.
      let at: number | null = null
      editor.state.doc.descendants((node, pos) => {
        if (
          node.type.name === "image" &&
          node.attrs["src"] === replace.src &&
          (at === null || Math.abs(pos - replace.pos) < Math.abs(at - replace.pos))
        )
          at = pos
      })
      if (at !== null) editor.view.dispatch(editor.state.tr.setNodeAttribute(at, "src", ref.url))
    } catch {
      toast({ tone: "error", title: t`The file could not be uploaded.`, description: file.name })
    } finally {
      setUploading((count) => count - 1)
    }
  }

  /** Uploads `files` and puts them at `range` (the caret when `null`). */
  const insertFiles = async (
    files: ReadonlyArray<File>,
    range: Range | null,
    accept: "image" | "file",
  ) => {
    const upload = props.upload
    if (upload === undefined || editor === undefined) return
    setUploading((count) => count + files.length)
    for (const file of files) {
      try {
        const ref = await upload(file)
        if (editor.isDestroyed) return
        if (!full) {
          insertUploadedFile(editor, ref)
          continue
        }
        const picture = accept === "image" || ref.mime.startsWith("image/")
        if (picture) {
          await loadPicture(ref.url)
          if (editor.isDestroyed) return
        }
        const at = range ?? { from: editor.state.selection.from, to: editor.state.selection.to }
        insertBlock(
          editor,
          at,
          picture
            ? // No alt text: a file name ("IMG_2041.png") describes nothing; the image's bar asks.
              { type: "image", attrs: { src: ref.url } }
            : { type: "fileAttachment", attrs: { fileId: ref.id, name: ref.name, size: ref.size } },
        )
        range = null
      } catch {
        toast({ tone: "error", title: t`The file could not be uploaded.`, description: file.name })
      } finally {
        setUploading((count) => count - 1)
      }
    }
  }
  const pickFile = (
    range: Range | null,
    accept: "image" | "file",
    replace?: { readonly src: string; readonly pos: number },
  ) => {
    pendingFile = replace === undefined ? { range, accept } : { range, accept, replace }
    if (filePicker === undefined) return
    filePicker.accept = accept === "image" ? "image/*" : ""
    filePicker.multiple = replace === undefined
    filePicker.click()
  }
  const pickReplacement = () => {
    const image = selectedImage(live)
    const src: unknown = image?.node.attrs["src"]
    if (image !== null && typeof src === "string") pickFile(null, "image", { src, pos: image.from })
  }

  const keys = Extension.create({
    name: "placeKeys",
    priority: 1000,
    addKeyboardShortcuts() {
      const own: Record<string, () => boolean> = {
        "Alt-F10": () => {
          setToolbarFocus((count) => count + 1)
          return true
        },
      }
      if (full) {
        own["Mod-f"] = () => {
          setFind("find")
          return true
        }
        own["Mod-h"] = () => {
          setFind("replace")
          return true
        }
      }
      for (const [key, run] of Object.entries(props.keys ?? {})) {
        own[key] = () => !pickerOpen(this.editor) && run(this.editor)
      }
      return own
    },
  })

  const views = editorNodeViews(owner)
  const sets = createEditorExtensions({
    views,
    ...(variant === "collab"
      ? {
          // Blocks drawn as Solid components read the app's contexts from where the editor is.
          componentBlocks: createComponentBlocks(
            currentBlockHost((run) => runWithOwner(owner, run)),
          ),
        }
      : {}),
  })
  const collabSchema = untrack(() => props.collabSchema)
  const schema =
    variant === "compact"
      ? sets.chat
      : variant === "collab" && collabSchema !== undefined
        ? collabSchema(sets.base)
        : sets.base
  const extensions: AnyExtension[] = [
    ...schema.map((extension) =>
      DRAGGABLE[extension.name] === true && extension instanceof Node
        ? extension.extend({ draggable: true })
        : extension,
    ),
    keys,
    CaretScroll,
    ...(variant === "collab" ? [] : [UndoRedo]),
    Placeholder.configure({ placeholder: () => props.placeholder ?? "" }),
    CodeHighlight,
    SlashCommand.configure({ onState: setSlash }),
    mention.extension,
    wikilink.extension,
    WikilinkInput,
    hash.extension,
    ...(props.tags === true ? [TagInput] : []),
    LinkNavigation.configure({ navigate: (path: string) => void navigate({ to: path }) }),
    ObsidianKeys,
    RestrictedClipboard.configure({ queryClient }),
    ...(full
      ? [
          embed.extension,
          CodeBar,
          FindReplace,
          CalloutBlank,
          Folding.configure({ storageKey: props.foldKey ?? null }),
          LivePreview.configure({
            docId: props.docId ?? null,
            loadAnchors: (target: string) => queryClient.fetchQuery(anchorsQuery(target as DocId)),
            loadTitle: async (target: string) => {
              const ref = await queryClient.fetchQuery(entityRefQuery(target as EntityId))
              return ref === null ? null : refLabel(ref, within())
            },
          }),
        ]
      : [ChatNewline, AttachmentCaret]),
    ...(props.extensions ?? []),
  ]
  const mountPoint = document.createElement("div")
  // Positioned: the menu of the table holding the caret is placed in it.
  mountPoint.className = "relative min-w-0"
  // A picture holds a quiet box until it is in (`rich-text.css`); loads do not bubble.
  const loaded = (event: Event) => {
    if (event.target instanceof HTMLImageElement) event.target.dataset["loaded"] = ""
  }
  mountPoint.addEventListener("load", loaded, true)
  mountPoint.addEventListener("error", loaded, true)
  // A composer that does not take focus at once (a conversation's, a comment's) gets its view in
  // the next frame: built with the page around it, editor and view together were the longest
  // freeze of opening a conversation.
  const viewLater = variant === "compact" && !props.autofocus
  editor = createEditor({
    element: viewLater ? null : mountPoint,
    extensions,
    ...(variant === "collab" ? {} : { content: (props.content ?? emptyDoc) as JSONContent }),
    editable: props.editable !== false,
    // The chat composer keeps only the input rules of quick messages.
    ...(variant === "compact" ? { enableInputRules: CHAT_INPUT_RULES } : {}),
    editorProps: {
      attributes: {
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": props.label,
        class: cx("rich-text", variant === "compact" && "rich-text-compact", props.class),
      },
      handlePaste: (_view, event) => {
        const files = [...(event.clipboardData?.files ?? [])]
        if (files.length === 0 || props.upload === undefined) return false
        event.preventDefault()
        void insertFiles(files, null, "file")
        return true
      },
      handleDrop: (view, event) => {
        const files = [...(event.dataTransfer?.files ?? [])]
        if (files.length === 0 || props.upload === undefined) return false
        event.preventDefault()
        const at = view.posAtCoords({ left: event.clientX, top: event.clientY })
        void insertFiles(files, at === null ? null : { from: at.pos, to: at.pos }, "file")
        return true
      },
    },
    onUpdate: ({ editor: changed }) => props.onChange?.(changed),
  })
  const live = editor
  if (owner !== null) {
    editorOwners.set(live, owner)
    onCleanup(() => editorOwners.delete(live))
  }

  // Slash commands follow the language, the features' commands and what the place allows.
  const featureCommands = fromStore(featureSlashCommands)
  createEffect(() => {
    const files = props.upload !== undefined
    const items: ReadonlyArray<SlashItem> = full
      ? docSlashItems(
          {
            pickImage: (range) => pickFile(range, "image"),
            pickFile: (range) => pickFile(range, "file"),
            embedTask: (range) =>
              live.chain().focus().deleteRange(range).insertContent("![[").run(),
          },
          [
            ...blockSlashItems(),
            ...(variant === "collab" ? featureSlashItems(featureCommands()) : []),
          ],
        ).filter((entry) => files || (entry.key !== "image" && entry.key !== "file"))
      : chatSlashItems(() => pickFile(null, "file")).filter(
          (entry) => files || entry.key !== "file",
        )
    live.storage.slashCommand.items = items
  })
  // Not an edit: no update event, so the text does not count as changed.
  createEffect(() => {
    const editable = props.editable !== false
    if (live.isEditable !== editable) live.setEditable(editable, false)
  })

  const ready = () => {
    props.onReady?.(live)
    props.filePicker?.(() => pickFile(null, "file"))
    if (props.autofocus === "end") focusEnd(live)
    else if (props.autofocus === true) focusEditor(live)
  }
  onMount(() => {
    if (!viewLater) return ready()
    // Not after the surface is gone: its cleanup cancels the frame (an editor without a view says
    // it is destroyed, so that cannot be asked).
    const frame = requestAnimationFrame(() => {
      live.mount(mountPoint)
      ready()
    })
    onCleanup(() => cancelAnimationFrame(frame))
  })

  // The field components may write into once it was written in; its code loads on that first focus.
  let releaseField: (() => void) | undefined
  let fieldGone = false
  const fieldFocused = () => {
    mountPoint.removeEventListener("focusin", fieldFocused)
    void import("./text-field.ts").then(({ editorTextField }) => {
      if (fieldGone || live.isDestroyed) return
      releaseField = trackTextField(
        mountPoint,
        editorTextField(live, fieldKind(), fieldItem()),
        true,
      )
    })
  }
  const fieldKind = () =>
    props.field ?? (variant === "collab" ? "doc" : variant === "compact" ? "message" : "text")
  // A doc's own text names the doc; any other (a description, a comment, a message) the item the
  // page shows.
  const fieldItem = () =>
    props.docId === undefined || props.docId === null
      ? openContext.get().item
      : { kind: "doc", id: props.docId, title: props.docTitle ?? "" }
  mountPoint.addEventListener("focusin", fieldFocused)
  onCleanup(() => {
    fieldGone = true
    mountPoint.removeEventListener("focusin", fieldFocused)
    releaseField?.()
  })

  return (
    <div class="relative flex min-w-0 flex-col">
      {props.header}
      <Show when={find()}>
        {(mode) => (
          <FindBar editor={live} replace={mode() === "replace"} onClose={() => setFind(null)} />
        )}
      </Show>
      <ChipMenu>{mountPoint}</ChipMenu>
      <input
        ref={(element) => (filePicker = element)}
        type="file"
        multiple
        class="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => {
          const files = [...(event.currentTarget.files ?? [])]
          const pending = pendingFile
          event.currentTarget.value = ""
          pendingFile = null
          if (files[0] !== undefined && pending?.replace !== undefined)
            void replaceImage(files[0], pending.replace)
          else if (files.length > 0)
            void insertFiles(files, pending?.range ?? null, pending?.accept ?? "file")
        }}
      />
      {/* Stays in view at the bottom of the scrolling text, wherever the file goes in. */}
      <Show when={uploading() > 0}>
        <p
          role="status"
          class="sticky bottom-3 z-10 mx-auto my-1 flex w-fit items-center gap-2 rounded-full bg-elevated px-3 py-1 text-sm text-fg-subtle shadow-lg ring-1 ring-line"
        >
          <Spinner size={12} />
          {t`Uploading…`}
        </p>
      </Show>
      {/* The menus wait for their data on their own: suspending the boundary around the editor
          would take the editor, its focus and the next keys off the page. */}
      <Suspense>
        <SlashMenu state={slash()} />
        <mention.Menu />
        <wikilink.Menu />
        <hash.Menu />
        <Show when={full}>
          <embed.Menu />
        </Show>
        <BubbleToolbar
          editor={live}
          focusRequest={toolbarFocus()}
          target={editorTarget(live, fieldKind, fieldItem)}
          {...(props.upload === undefined || !full ? {} : { onReplaceImage: pickReplacement })}
        />
        <Show when={full}>
          <TableMenu editor={live} frame={mountPoint} focusRequest={toolbarFocus()} />
        </Show>
      </Suspense>
    </div>
  )
}

/** A picker (`@`, `[[`, `#`…) has its trigger open: its keys come first. */
const pickerOpen = (editor: Editor): boolean =>
  editor.state.plugins.some((plugin) => {
    const state: unknown = plugin.getState(editor.state)
    return (
      typeof state === "object" &&
      state !== null &&
      "active" in state &&
      state.active === true &&
      "range" in state
    )
  })
