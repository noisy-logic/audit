import { useEffect, useId, useRef, useState } from "react"
import { t as translate } from "@lingui/core/macro"
import { Trans, useLingui } from "@lingui/react/macro"
import { Extension, type Editor as CoreEditor } from "@tiptap/core"
import {
  EditorContent,
  useEditor,
  useEditorState,
  type Editor,
  type JSONContent,
} from "@tiptap/react"
import {
  AtSign,
  Bold,
  Code,
  Italic,
  Link2,
  List,
  ListOrdered,
  Paperclip,
  Quote,
  Send,
  SquareCode,
  Strikethrough,
  Type,
  type LucideIcon,
} from "lucide-react"
import { WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import type { ChannelId, DocId, EntityId } from "@audit/domain/ids"
import type { RichDoc } from "@audit/domain/tasks/schema"
import { Button } from "@audit/ui/button.tsx"
import { Input } from "@audit/ui/input.tsx"
import { Label } from "@audit/ui/label.tsx"
import { Popover, PopoverContent, PopoverTrigger } from "@audit/ui/popover.tsx"
import { Toolbar } from "@audit/ui/toolbar.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "@audit/ui/tooltip.tsx"
import { CHAT_INPUT_RULES } from "@audit/web-core/editor/extensions"
import { chatExtensions } from "../docs/editor-extensions.ts"
import { SlashCommand, type SlashItem, type SlashState } from "@audit/web-core/editor/slash"
import { SlashMenu } from "../docs/slash-menu.tsx"
import { AttachmentCaret } from "@audit/web-core/editor/attachment-caret"
import { emptyDoc } from "@audit/web-core/tasks/rich-text"
import { callApi } from "@audit/web-core/api"
import { uploadFile } from "@audit/web-core/upload"
import { ErrorMessage } from "../feedback.tsx"
import { MentionPickerMenu, useMentionPicker } from "../mentions/mention-picker-menu.tsx"
import { MentionShortcuts } from "@audit/web-core/editor/mention-shortcuts"
import { useWikilinkPicker, WikilinkPickerMenu } from "../mentions/wikilink-picker-menu.tsx"
import { draftPrefix } from "@audit/web-core/person-storage"
import { readDraft, writeDraft } from "@audit/web-core/chat/drafts"
import { useLinkNavigation, useRestrictedClipboard } from "../editor/editor-hooks.ts"

const TYPING_REFRESH_MS = 2000
// A message is not a doc: `[[#heading` has no current doc to list, so the picker gets no id.
const NO_DOC = "" as DocId
const DRAFT_SAVE_MS = 400
const FORMATTING_KEY = "audit.chatFormatting"

/**
 * Enter sends, so Shift+Enter is the newline: a new line in a code block, a new item in a list,
 * and a line break anywhere else. Runs before the hard-break shortcut.
 */
const ChatNewline = Extension.create({
  name: "chatNewline",
  priority: 1000,
  addKeyboardShortcuts() {
    return {
      "Shift-Enter": ({ editor }) =>
        editor.commands.first(({ commands }) => [
          () => commands.newlineInCode(),
          () => commands.splitListItem("listItem"),
          () => commands.splitListItem("taskItem"),
        ]),
    }
  },
})

/** True when the document has no text and no embedded content. */
export const isBlankDoc = (doc: RichDoc): boolean => {
  const walk = (node: unknown): boolean => {
    if (typeof node !== "object" || node === null) return true
    const record = node as { type?: unknown; text?: unknown; content?: unknown }
    if (record.type === "image" || record.type === "fileAttachment") return false
    if (record.type === "mention" || record.type === "wikilink") return false
    if (typeof record.text === "string" && record.text.trim() !== "") return false
    return !Array.isArray(record.content) || record.content.every(walk)
  }
  return walk(doc)
}

/** Types `text` at the caret, so a picker trigger (`@`, `[[`, `/`) opens as if typed. */
const typeAtCaret = (editor: CoreEditor, text: string) => {
  const { from } = editor.state.selection
  const before = editor.state.doc.textBetween(Math.max(0, from - 1), from, "\n", "\n")
  const lead = before === "" || /\s/.test(before) ? "" : " "
  editor
    .chain()
    .focus()
    .insertContent(lead + text)
    .run()
}

/** The chat's slash commands, in menu order; titles follow the active language. */
const chatSlashItems = (pickFile: () => void): ReadonlyArray<SlashItem> => [
  {
    key: "bullets",
    title: translate`Bulleted list`,
    keywords: ["ul", "list"],
    run: (editor, range) => editor.chain().focus().deleteRange(range).toggleBulletList().run(),
  },
  {
    key: "numbers",
    title: translate`Numbered list`,
    keywords: ["ol", "ordered"],
    run: (editor, range) => editor.chain().focus().deleteRange(range).toggleOrderedList().run(),
  },
  {
    key: "tasks",
    title: translate`Checklist`,
    keywords: ["todo", "check"],
    run: (editor, range) => editor.chain().focus().deleteRange(range).toggleTaskList().run(),
  },
  {
    key: "quote",
    title: translate`Quote`,
    keywords: ["blockquote"],
    run: (editor, range) => editor.chain().focus().deleteRange(range).toggleBlockquote().run(),
  },
  {
    key: "code",
    title: translate`Code block`,
    keywords: ["pre", "snippet"],
    run: (editor, range) => editor.chain().focus().deleteRange(range).toggleCodeBlock().run(),
  },
  {
    key: "file",
    title: translate`Attach a file`,
    keywords: ["upload", "attach", "image"],
    run: (editor, range) => {
      editor.chain().focus().deleteRange(range).run()
      pickFile()
    },
  },
  {
    key: "mention",
    title: translate`Mention someone`,
    keywords: ["@", "person", "people"],
    run: (editor, range) => {
      editor.chain().focus().deleteRange(range).run()
      typeAtCaret(editor, "@")
    },
  },
  {
    key: "link",
    title: translate`Link a doc, task or person`,
    keywords: ["[[", "wikilink", "doc", "task"],
    run: (editor, range) => {
      editor.chain().focus().deleteRange(range).run()
      typeAtCaret(editor, "[[")
    },
  },
]

function ToolButton({
  label,
  icon: Icon,
  pressed,
  onClick,
  shortcut,
}: {
  readonly label: string
  readonly icon: LucideIcon
  readonly pressed?: boolean
  readonly onClick: () => void
  readonly shortcut?: string
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="text-fg-muted aria-pressed:text-fg-strong"
            aria-label={label}
            aria-pressed={pressed}
            aria-keyshortcuts={shortcut}
            onClick={onClick}
          />
        }
      >
        <Icon aria-hidden />
      </TooltipTrigger>
      <TooltipContent>{shortcut === undefined ? label : `${label} · ${shortcut}`}</TooltipContent>
    </Tooltip>
  )
}

/** Inline and block formatting for the selection; each button names its keyboard shortcut. */
function FormattingBar({ editor }: { readonly editor: Editor }) {
  const { t } = useLingui()
  const active = useEditorState({
    editor,
    selector: ({ editor: instance }) => ({
      bold: instance.isActive("bold"),
      italic: instance.isActive("italic"),
      strike: instance.isActive("strike"),
      code: instance.isActive("code"),
      link: instance.isActive("link"),
      bulletList: instance.isActive("bulletList"),
      orderedList: instance.isActive("orderedList"),
      blockquote: instance.isActive("blockquote"),
      codeBlock: instance.isActive("codeBlock"),
    }),
  })
  const chain = () => editor.chain().focus()
  return (
    <Toolbar
      aria-label={t`Formatting`}
      className="flex flex-wrap items-center gap-0.5 border-b border-hairline px-1.5 py-1"
    >
      <ToolButton
        label={t`Bold`}
        icon={Bold}
        pressed={active.bold}
        shortcut="Control+B"
        onClick={() => chain().toggleBold().run()}
      />
      <ToolButton
        label={t`Italic`}
        icon={Italic}
        pressed={active.italic}
        shortcut="Control+I"
        onClick={() => chain().toggleItalic().run()}
      />
      <ToolButton
        label={t`Strikethrough`}
        icon={Strikethrough}
        pressed={active.strike}
        shortcut="Control+Shift+S"
        onClick={() => chain().toggleStrike().run()}
      />
      <ToolButton
        label={t`Inline code`}
        icon={Code}
        pressed={active.code}
        shortcut="Control+E"
        onClick={() => chain().toggleCode().run()}
      />
      <LinkButton editor={editor} active={active.link} />
      <span aria-hidden className="mx-1 h-4 w-px bg-hairline" />
      <ToolButton
        label={t`Bulleted list`}
        icon={List}
        pressed={active.bulletList}
        onClick={() => chain().toggleBulletList().run()}
      />
      <ToolButton
        label={t`Numbered list`}
        icon={ListOrdered}
        pressed={active.orderedList}
        onClick={() => chain().toggleOrderedList().run()}
      />
      <ToolButton
        label={t`Quote`}
        icon={Quote}
        pressed={active.blockquote}
        onClick={() => chain().toggleBlockquote().run()}
      />
      <ToolButton
        label={t`Code block`}
        icon={SquareCode}
        pressed={active.codeBlock}
        onClick={() => chain().toggleCodeBlock().run()}
      />
    </Toolbar>
  )
}

/** Adds a link to the selection, or removes the one under the caret. */
function LinkButton({ editor, active }: { readonly editor: Editor; readonly active: boolean }) {
  const { t } = useLingui()
  const [open, setOpen] = useState(false)
  const [href, setHref] = useState("")
  const inputId = useId()
  if (active) {
    return (
      <ToolButton
        label={t`Remove link`}
        icon={Link2}
        pressed
        onClick={() => editor.chain().focus().extendMarkRange("link").unsetLink().run()}
      />
    )
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) setHref("")
      }}
    >
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="text-fg-muted"
            aria-label={t`Link`}
          />
        }
      >
        <Link2 aria-hidden />
      </PopoverTrigger>
      <PopoverContent align="start" side="top" aria-label={t`Link`}>
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault()
            const value = href.trim()
            if (value !== "") {
              const chain = editor.chain().focus().extendMarkRange("link")
              if (editor.state.selection.empty) {
                chain
                  .insertContent({
                    type: "text",
                    text: value,
                    marks: [{ type: "link", attrs: { href: value } }],
                  })
                  .run()
              } else {
                chain.setLink({ href: value }).run()
              }
            }
            setOpen(false)
          }}
        >
          <Label htmlFor={inputId}>
            <Trans>Link address</Trans>
          </Label>
          <Input
            id={inputId}
            type="url"
            inputMode="url"
            placeholder="https://"
            value={href}
            onChange={(event) => setHref(event.target.value)}
          />
          <div className="flex justify-end">
            <Button type="submit" size="sm">
              <Trans>Add link</Trans>
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  )
}

const readFormattingOpen = (): boolean => {
  try {
    return localStorage.getItem(FORMATTING_KEY) === "open"
  } catch {
    return false
  }
}

interface ComposerProps {
  readonly channelId: ChannelId
  readonly placeholder: string
  readonly submitLabel: string
  readonly submitIcon?: LucideIcon
  readonly onSubmit: (body: RichDoc) => Promise<void>
  readonly onTyping?: (typing: boolean) => void
  readonly onCancel?: () => void
  /** Starting content; wins over a stored draft (an AI draft or the message being edited). */
  readonly initial?: RichDoc | undefined
  /** Keeps unsent text under this key (see `drafts.ts`) until it is sent. */
  readonly draftKey?: string
  /** Where "Create doc" in the `[[` menu puts a new doc: the channel's project, else the space. */
  readonly docParentId?: EntityId | null
  /** Takes focus when it mounts, with the caret at the end (editing a message). */
  readonly focusOnMount?: boolean
  /** Set to attach files to this message while it is mounted (files dropped on the chat pane). */
  readonly attachFilesRef?: { current: ((files: ReadonlyArray<File>) => void) | null }
}

/**
 * Chat message composer: Enter sends and Shift+Enter starts a new line; `@` mentions, `[[` links
 * a doc, task, person, channel or event, and `/` lists commands. Files can be attached, pasted
 * or dropped. The box grows with its content up to a limit, then scrolls.
 */
export function Composer({
  channelId,
  placeholder,
  submitLabel,
  submitIcon: SubmitIcon = Send,
  onSubmit,
  onTyping,
  onCancel,
  initial,
  draftKey,
  docParentId = null,
  focusOnMount = false,
  attachFilesRef,
}: ComposerProps) {
  const { t } = useLingui()
  const hintId = useId()
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const [uploading, setUploading] = useState(0)
  const [formatting, setFormatting] = useState(readFormattingOpen)
  const [slash, setSlash] = useState<SlashState | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const editorRef = useRef<CoreEditor | null>(null)
  const picker = useMentionPicker()
  const wikilink = useWikilinkPicker({
    docId: NO_DOC,
    docTitle: "",
    editor: () => editorRef.current,
    onCreateDoc: async (title) => {
      const doc = await callApi((api) =>
        api.docs.create({ payload: { parentId: docParentId ?? WORKSPACE_SPACE_ID, title } }),
      )
      return { id: doc.id, title: doc.title }
    },
  })
  const links = useLinkNavigation()
  const restrictedClipboard = useRestrictedClipboard()
  const startDoc = initial ?? (draftKey === undefined ? undefined : readDraft(draftKey)) ?? emptyDoc
  const [empty, setEmpty] = useState(() => isBlankDoc(startDoc))
  const typingAt = useRef(0)
  const pickerOpen = useRef(false)
  const submitRef = useRef<() => void>(() => undefined)
  const attachRef = useRef<(files: ReadonlyArray<File>) => void>(() => undefined)
  const draftTimer = useRef(0)
  // The draft waiting for its timer, and whose it is: closing the composer (Escape from a thread)
  // stores it at once rather than dropping it, unless someone else has signed in meanwhile.
  const pendingDraft = useRef<{ doc: RichDoc; person: string } | null>(null)
  useEffect(() => {
    pickerOpen.current = picker.trigger !== null || wikilink.trigger !== null || slash !== null
  })

  const saveDraft = (doc: RichDoc) => {
    if (draftKey === undefined) return
    window.clearTimeout(draftTimer.current)
    pendingDraft.current = { doc, person: draftPrefix() }
    draftTimer.current = window.setTimeout(() => {
      pendingDraft.current = null
      writeDraft(draftKey, isBlankDoc(doc) ? null : doc)
    }, DRAFT_SAVE_MS)
  }

  const editor = useEditor({
    extensions: [
      ...chatExtensions,
      restrictedClipboard,
      picker.extension,
      wikilink.extension,
      SlashCommand.configure({ onState: setSlash }),
      MentionShortcuts,
      links,
      ChatNewline,
      AttachmentCaret,
    ],
    enableInputRules: CHAT_INPUT_RULES,
    content: startDoc as JSONContent,
    autofocus: focusOnMount ? "end" : false,
    immediatelyRender: false,
    editorProps: {
      attributes: {
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": placeholder,
        "aria-describedby": hintId,
        class:
          "rich-text rich-text-compact min-h-10 max-h-[40dvh] overflow-y-auto px-3 py-2 text-base outline-none md:max-h-60",
      },
      handleKeyDown: (_view, event) => {
        if (event.key === "Escape" && onCancel !== undefined && !pickerOpen.current) {
          event.preventDefault()
          onCancel()
          return true
        }
        if (event.key !== "Enter" || event.shiftKey || event.isComposing || pickerOpen.current) {
          return false
        }
        event.preventDefault()
        submitRef.current()
        return true
      },
      handlePaste: (_view, event) => {
        const files = [...(event.clipboardData?.files ?? [])]
        if (files.length === 0) return false
        event.preventDefault()
        attachRef.current(files)
        return true
      },
      handleDrop: (_view, event) => {
        const files = [...(event.dataTransfer?.files ?? [])]
        if (files.length === 0) return false
        event.preventDefault()
        attachRef.current(files)
        return true
      },
    },
    onCreate: ({ editor: created }) => {
      editorRef.current = created
    },
    onUpdate: ({ editor: instance }) => {
      const doc = instance.getJSON() as RichDoc
      const blank = isBlankDoc(doc)
      setEmpty(blank)
      saveDraft(doc)
      if (onTyping === undefined) return
      if (blank) {
        typingAt.current = 0
        onTyping(false)
        return
      }
      const now = Date.now()
      if (now - typingAt.current < TYPING_REFRESH_MS) return
      typingAt.current = now
      onTyping(true)
    },
  })

  useEffect(
    () => () => {
      window.clearTimeout(draftTimer.current)
      const pending = pendingDraft.current
      if (draftKey === undefined || pending === null || pending.person !== draftPrefix()) return
      writeDraft(draftKey, isBlankDoc(pending.doc) ? null : pending.doc)
    },
    [draftKey],
  )

  // Rebuilt after each render so the titles follow the active language.
  useEffect(() => {
    if (editor === null) return
    Object.assign(editor.storage.slashCommand, {
      items: chatSlashItems(() => fileInput.current?.click()),
    })
  })

  const submit = async () => {
    if (editor === null || busy || uploading > 0) return
    const doc = editor.getJSON() as RichDoc
    if (isBlankDoc(doc)) return
    setBusy(true)
    setError(null)
    try {
      await onSubmit(doc)
      editor.commands.clearContent(true)
      window.clearTimeout(draftTimer.current)
      pendingDraft.current = null
      if (draftKey !== undefined) writeDraft(draftKey, null)
      typingAt.current = 0
      onTyping?.(false)
    } catch (caught) {
      setError(caught)
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    submitRef.current = () => void submit()
  })

  const attach = async (files: ReadonlyArray<File>) => {
    if (editor === null) return
    setError(null)
    for (const file of files) {
      setUploading((count) => count + 1)
      try {
        const ref = await uploadFile(file, channelId)
        const node = ref.mime.startsWith("image/")
          ? { type: "image", attrs: { src: `/files/${ref.id}`, alt: ref.name } }
          : { type: "fileAttachment", attrs: { fileId: ref.id, name: ref.name, size: ref.size } }
        // Both are blocks: inserted alone they stay selected, and the next insert (a space, the
        // next file, typed text) would replace them. An empty paragraph after takes the caret.
        editor
          .chain()
          .focus()
          .insertContentAt(editor.state.selection.to, [node, { type: "paragraph" }])
          .run()
      } catch (caught) {
        setError(caught)
      } finally {
        setUploading((count) => count - 1)
      }
    }
  }
  useEffect(() => {
    attachRef.current = (files) => void attach(files)
  })
  useEffect(() => {
    if (attachFilesRef === undefined) return
    attachFilesRef.current = (files) => attachRef.current(files)
    return () => {
      attachFilesRef.current = null
    }
  }, [attachFilesRef])

  const toggleFormatting = () => {
    const next = !formatting
    setFormatting(next)
    try {
      localStorage.setItem(FORMATTING_KEY, next ? "open" : "closed")
    } catch {
      // Storage unavailable: the choice lasts until reload.
    }
  }

  return (
    <div className="space-y-1">
      <MentionPickerMenu picker={picker} />
      <WikilinkPickerMenu picker={wikilink} />
      {slash === null ? null : <SlashMenu state={slash} />}
      {/* Files dropped on the toolbar or the border land in the message too, never in the tab. */}
      <div
        className="rounded-lg border border-control bg-surface focus-within:border-focus focus-within:outline-1 focus-within:outline-focus"
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes("Files")) event.preventDefault()
        }}
        onDrop={(event) => {
          // A drop on the text itself was taken by the editor already.
          if (event.defaultPrevented || event.dataTransfer.files.length === 0) return
          event.preventDefault()
          void attach([...event.dataTransfer.files])
        }}
      >
        {formatting && editor !== null ? <FormattingBar editor={editor} /> : null}
        <div className="relative">
          <EditorContent editor={editor} />
          {empty ? (
            <span
              aria-hidden
              className="pointer-events-none absolute start-3 top-2 max-w-[calc(100%-1.5rem)] truncate text-base text-fg-muted"
            >
              {placeholder}
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-0.5 px-1.5 pb-1.5">
          <input
            ref={fileInput}
            type="file"
            multiple
            className="hidden"
            tabIndex={-1}
            aria-hidden
            onChange={(event) => {
              const files = [...(event.target.files ?? [])]
              event.target.value = ""
              if (files.length > 0) void attach(files)
            }}
          />
          <ToolButton
            label={formatting ? t`Hide formatting` : t`Show formatting`}
            icon={Type}
            pressed={formatting}
            onClick={toggleFormatting}
          />
          <ToolButton
            label={t`Attach file`}
            icon={Paperclip}
            onClick={() => fileInput.current?.click()}
          />
          <ToolButton
            label={t`Mention someone`}
            icon={AtSign}
            onClick={() => {
              if (editor !== null) typeAtCaret(editor, "@")
            }}
          />
          <p
            id={hintId}
            className="ms-2 min-w-0 flex-1 truncate text-xs text-fg-muted max-md:sr-only"
          >
            {uploading > 0 ? (
              <Trans>Uploading…</Trans>
            ) : (
              <Trans>Enter to send · Shift+Enter for a new line · / for commands</Trans>
            )}
          </p>
          {onCancel === undefined ? null : (
            <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
              {t`Cancel`}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            className="ms-auto"
            disabled={busy || uploading > 0 || empty}
            onClick={() => void submit()}
          >
            <SubmitIcon aria-hidden />
            {submitLabel}
          </Button>
        </div>
      </div>
      {error === null ? null : <ErrorMessage error={error} />}
    </div>
  )
}
