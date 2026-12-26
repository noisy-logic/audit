import type { Editor } from "@tiptap/core"
import { EditorContent, useEditor } from "@tiptap/react"
import { useRef } from "react"
import { WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import type { DocId } from "@audit/domain/ids"
import { callApi } from "@audit/web-core/api"
import { baseExtensions } from "../docs/editor-extensions.ts"
import type { JSONContent } from "@tiptap/react"
import type { RichDoc } from "@audit/domain/tasks/schema"
import { emptyDoc } from "@audit/web-core/tasks/rich-text"
import { MentionShortcuts } from "../mentions/mention-shortcuts.ts"
import { MentionPickerMenu, useMentionPicker } from "../mentions/mention-picker-menu.tsx"
import { useWikilinkPicker, WikilinkPickerMenu } from "../mentions/wikilink-picker-menu.tsx"
import { RichToolbar } from "../editor/rich-toolbar.tsx"
import { useLinkNavigation } from "../editor/link-navigation.ts"
import { useRestrictedClipboard } from "../editor/restricted-clipboard.ts"
import { TagInput } from "../tags/tag-input.ts"
import { TagPickerMenu, useTagPicker } from "../tags/tag-picker.tsx"

interface RichEditorProps {
  readonly value: RichDoc | null
  readonly label: string
  readonly onChange?: (doc: RichDoc) => void
  /** Typing `#tag` makes a tag, with autocomplete: where tags count (task descriptions). */
  readonly tags?: boolean
  /** Puts the caret at the end on mount: the editor opened because someone asked to write. */
  readonly focusOnMount?: boolean
}

/** No doc is being edited: `[[` lists other items only. */
const NO_DOC = "" as DocId

/**
 * Tiptap editor for task and event descriptions and task and doc comments, with a minimal
 * keyboard-operable toolbar, `@` mentions and `[[` links (the picker chat uses). Content is read
 * once at mount. Read-only text renders with `RichText` instead.
 */
export function RichEditor({
  value,
  label,
  onChange,
  tags = false,
  focusOnMount = false,
}: RichEditorProps) {
  const picker = useMentionPicker()
  const editorRef = useRef<Editor | null>(null)
  const wikilink = useWikilinkPicker({
    docId: NO_DOC,
    docTitle: "",
    editor: () => editorRef.current,
    onCreateDoc: async (title) => {
      const doc = await callApi((api) =>
        api.docs.create({ payload: { parentId: WORKSPACE_SPACE_ID, title } }),
      )
      return { id: doc.id, title: doc.title }
    },
  })
  const tagPicker = useTagPicker()
  const links = useLinkNavigation()
  const restrictedClipboard = useRestrictedClipboard()
  const editor = useEditor({
    extensions: [
      ...baseExtensions,
      restrictedClipboard,
      picker.extension,
      wikilink.extension,
      ...(tags ? [tagPicker.extension, TagInput] : []),
      MentionShortcuts,
      links,
    ],
    content: (value ?? emptyDoc) as JSONContent,
    autofocus: focusOnMount ? "end" : false,
    immediatelyRender: false,
    onCreate: ({ editor: instance }) => {
      editorRef.current = instance
    },
    editorProps: {
      attributes: {
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": label,
        class: "rich-text min-h-16 px-3 py-2 text-sm focus:outline-none",
      },
    },
    onUpdate: ({ editor: instance }) => {
      if (onChange === undefined) return
      const doc: RichDoc = { ...instance.getJSON() }
      onChange(doc)
    },
  })

  if (editor === null) return null

  return (
    <div className="rounded-md border bg-surface focus-within:ring-2 focus-within:ring-focus">
      <MentionPickerMenu picker={picker} />
      <WikilinkPickerMenu picker={wikilink} />
      {tags ? <TagPickerMenu picker={tagPicker} /> : null}
      <RichToolbar editor={editor} label={label} />
      <EditorContent editor={editor} />
    </div>
  )
}
