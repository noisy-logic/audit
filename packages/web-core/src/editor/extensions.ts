/**
 * The editor's extension sets: the shared schema (`@audit/editor`) with the web's behaviour, and
 * node views the interface supplies. A node without a view renders the schema's HTML, as in tests.
 */
import { Extension, type AnyExtension, type NodeViewRenderer } from "@tiptap/core"
import { defaultDeleteFilter, defaultProtectedNodes, ySyncPluginKey } from "@tiptap/y-tiptap"
import { Collaboration } from "@tiptap/extension-collaboration"
import { CollaborationCaret } from "@tiptap/extension-collaboration-caret"
import type { HocuspocusProvider } from "@hocuspocus/provider"
import * as Y from "yjs"
import {
  Embed,
  FileAttachment,
  Mention,
  TaskEmbed,
  Wikilink,
  extensions as sharedExtensions,
} from "@audit/editor/extensions"
import { isSafeHref } from "@audit/editor/href"
import { MarkdownPaste } from "./markdown-clipboard.ts"
import { MarkdownShortcuts } from "./markdown-shortcuts.ts"
import { MentionShortcuts } from "./mention-shortcuts.ts"
import { mathNodes } from "./math-nodes.ts"
import { MermaidPreview } from "./mermaid-preview.ts"

/** The interface's node views, by node name. */
export interface EditorNodeViews {
  readonly mention: NodeViewRenderer
  readonly wikilink: NodeViewRenderer
  readonly taskEmbed: NodeViewRenderer
  readonly fileAttachment: NodeViewRenderer
  readonly mathInline: NodeViewRenderer
  readonly mathBlock: NodeViewRenderer
  readonly embed: NodeViewRenderer
}

/** What the interface brings to the editor besides the schema. */
export interface EditorHost {
  readonly views?: Partial<EditorNodeViews>
  /** Installed components' code blocks (`ComponentBlocks`); docs only, never chat. */
  readonly componentBlocks?: AnyExtension
}

/** Shared schema extensions the views replace; Y.UndoManager replaces undo/redo. */
const OVERRIDDEN = new Set([
  "mention",
  "wikilink",
  "taskEmbed",
  "fileAttachment",
  "mathInline",
  "mathBlock",
  "embed",
])

/**
 * The `link` mark's web behaviour; the schema is unchanged, so the server reads the same documents.
 * Links render as `a.rich-link` (styled by `rich-text.css`); typing `[text](url)` or pasting a URL
 * makes a link, a typed URL autolinks, and only destinations the server keeps are accepted.
 * Clicks are handled by `LinkNavigation`, not by the mark, so `openOnClick` is off.
 */
const linkOptions = {
  openOnClick: false,
  enableClickSelection: false,
  autolink: true,
  linkOnPaste: true,
  markdownLinks: true,
  HTMLAttributes: { class: "rich-link" },
  isAllowedUri: (url: string) => isSafeHref(url),
}

/** A shared node drawn by the interface's view, or by its schema HTML without one. */
const withView = <T extends AnyExtension>(
  node: T,
  view: NodeViewRenderer | undefined,
): AnyExtension => (view === undefined ? node : node.extend({ addNodeView: () => view }))

/**
 * Input rules the chat composer keeps: inline formatting, links, lists, quotes, code and task
 * refs (`engineering#34`). Headings and dividers stay out of quick messages (they still render when
 * pasted).
 */
export const CHAT_INPUT_RULES = [
  "bold",
  "italic",
  "strike",
  "code",
  "highlight",
  "link",
  "mathInline",
  "bulletList",
  "orderedList",
  "taskItem",
  "blockquote",
  "codeBlock",
  "mentionShortcuts",
  "markdownShortcuts",
]

/**
 * The extension sets of one interface:
 * - `base`, for task descriptions and other rich text: keeps the ids it is given but does not
 *   generate block ids (only doc blocks are link targets);
 * - `chat`, the composer's smaller set: Mermaid and component code stay code, an embed stays its
 *   schema placeholder rather than loading its target;
 * - `collab`, a live doc with generated block ids, shared history and carets.
 */
export const createEditorExtensions = (host: EditorHost = {}) => {
  const views = host.views ?? {}
  const embed = withView(Embed, views.embed)
  const { mathInlineNode, mathBlockNode } = mathNodes({
    inline: views.mathInline,
    block: views.mathBlock,
  })
  const base: AnyExtension[] = [
    ...sharedExtensions
      .filter((extension) => !OVERRIDDEN.has(extension.name))
      .map((extension): AnyExtension => {
        if (extension.name === "starterKit") return extension.configure({ link: linkOptions })
        if (extension.name === "blockId") return extension.configure({ updateDocument: false })
        return extension
      }),
    withView(Mention, views.mention),
    withView(Wikilink, views.wikilink),
    withView(TaskEmbed, views.taskEmbed),
    withView(FileAttachment, views.fileAttachment),
    mathInlineNode,
    mathBlockNode,
    embed,
    MarkdownPaste,
    MarkdownShortcuts,
    MentionShortcuts,
    MermaidPreview,
    ...(host.componentBlocks === undefined ? [] : [host.componentBlocks]),
  ]
  const chat = base
    .filter(
      (extension) => extension.name !== MermaidPreview.name && extension !== host.componentBlocks,
    )
    .map((extension) => (extension === embed ? Embed : extension))
  return {
    base,
    chat,
    collab: (ydoc: Y.Doc, provider: HocuspocusProvider, user: CollabUser) =>
      collabExtensions(base, ydoc, provider, user),
  }
}

export interface CollabUser {
  readonly name: string
  readonly color: string
}

/**
 * Extensions for a live document bound to `ydoc`, with caret presence over `provider`. Doc blocks
 * get stable ids (`BlockId`), the targets of heading and block links.
 */
const collabExtensions = (
  base: ReadonlyArray<AnyExtension>,
  ydoc: Y.Doc,
  provider: HocuspocusProvider,
  user: CollabUser,
) => {
  // Two panes showing one doc share its Yjs document (`live-docs.ts`), and every editor
  // writes to it with the same origin. Each pane's history takes only the changes made while it
  // was applying its own transaction, so undo there never takes back what the other pane typed.
  let applying = false
  const undoManager = new Y.UndoManager(ydoc.getXmlFragment("default"), {
    trackedOrigins: new Set([ySyncPluginKey]),
    deleteFilter: (item) => defaultDeleteFilter(item, defaultProtectedNodes),
    captureTransaction: (transaction) => applying && transaction.meta.get("addToHistory") !== false,
  })
  const start = () => {
    applying = true
  }
  const PaneHistory = Extension.create({
    name: "paneHistory",
    onBeforeCreate() {
      this.editor.on("beforeTransaction", start)
    },
    onTransaction() {
      applying = false
    },
    onDestroy() {
      this.editor.off("beforeTransaction", start)
      undoManager.destroy()
    },
  })
  return [
    ...base.map((extension) =>
      extension.name === "blockId" ? extension.configure({ updateDocument: true }) : extension,
    ),
    Collaboration.configure({ document: ydoc, field: "default", yUndoOptions: { undoManager } }),
    PaneHistory,
    CollaborationCaret.configure({ provider, user }),
  ]
}
