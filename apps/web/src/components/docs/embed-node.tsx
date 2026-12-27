import type { NodeViewProps } from "@tiptap/react"
import { NodeViewWrapper, ReactNodeViewRenderer } from "@tiptap/react"
import { linkTargetOf } from "@audit/editor/links"
import { RichText } from "../rich-text/rich-text.tsx"
import { EmbedBlock } from "./embed.tsx"

const renderDoc = (doc: Record<string, unknown>) => <RichText doc={doc} />

/** The editor's `embed`: the target rendered read-only, as in reading mode. */
const EmbedView = (props: NodeViewProps) => {
  return (
    <NodeViewWrapper contentEditable={false}>
      <EmbedBlock {...linkTargetOf({ attrs: props.node.attrs })} renderDoc={renderDoc} />
    </NodeViewWrapper>
  )
}

/** The embed card, for `createEditorExtensions`. */
export const embedView = ReactNodeViewRenderer(EmbedView)
