import { createEditorExtensions } from "@audit/web-core/editor/extensions"
import { mathNodeViews } from "../blocks/math-node.tsx"
import { ComponentBlocks } from "../extensions/doc-blocks-extension.ts"
import { mentionView } from "../mentions/mention-node.tsx"
import { wikilinkView } from "../mentions/wikilink-node.tsx"
import { embedView } from "./embed-node.tsx"
import { fileAttachmentView, taskEmbedView } from "./nodes.tsx"

/** The editor's extension sets with the React node views (`createEditorExtensions`). */
const sets = createEditorExtensions({
  views: {
    mention: mentionView,
    wikilink: wikilinkView,
    taskEmbed: taskEmbedView,
    fileAttachment: fileAttachmentView,
    mathInline: mathNodeViews.inline,
    mathBlock: mathNodeViews.block,
    embed: embedView,
  },
  componentBlocks: ComponentBlocks,
})

export const baseExtensions = sets.base
export const chatExtensions = sets.chat
export const collabExtensions = sets.collab
