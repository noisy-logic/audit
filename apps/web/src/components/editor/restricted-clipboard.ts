import { t } from "@lingui/core/macro"
import type { QueryClient } from "@tanstack/react-query"
import { useQueryClient } from "@tanstack/react-query"
import { Extension, getText, getTextSerializersFromSchema } from "@tiptap/core"
import { DOMSerializer, Fragment, Slice, type Schema } from "@tiptap/pm/model"
import { Plugin, PluginKey } from "@tiptap/pm/state"
import { useMemo } from "react"
import { toast } from "sonner"
import type { EntityId } from "@audit/domain/ids"
import type { JsonNode } from "@audit/editor/json"
import { privateRefIds, refLabels, relabelRefs, type RefLabel } from "@audit/editor/links"
import { schema as editorSchema } from "@audit/editor/schema"
import { entityRefQuery } from "@audit/web-core/docs/queries"
import { toMarkdown } from "./markdown-clipboard.ts"

/**
 * Copies follow what the reader sees: a mention, link or embed whose target the reader may not
 * see reads "Restricted item", never the title stored in the text (which a shared doc's editing
 * state carries for every reader). A target counts as hidden when the server said so, when it names
 * nothing, or when it has not been checked yet.
 */
const isHidden = (queryClient: QueryClient, id: string): boolean => {
  const ref = queryClient.getQueryData(entityRefQuery(id as EntityId).queryKey)
  return ref === undefined || ref === null || ref.restricted
}

/** The targets in `doc` the reader may not see, from what the chips already resolved. */
export const hiddenRefIds = (queryClient: QueryClient, doc: JsonNode): ReadonlySet<string> =>
  new Set(privateRefIds(doc).filter((id) => isHidden(queryClient, id)))

/** The same, checking targets nothing has resolved yet; a failed check counts as hidden. */
export const resolveHiddenRefIds = async (
  queryClient: QueryClient,
  doc: JsonNode,
): Promise<ReadonlySet<string>> => {
  const ids = privateRefIds(doc)
  const hidden = await Promise.all(
    ids.map((id) =>
      queryClient.ensureQueryData(entityRefQuery(id as EntityId)).then(
        (ref) => ref === null || ref.restricted,
        () => true,
      ),
    ),
  )
  return new Set(ids.filter((_, index) => hidden[index]))
}

/** `doc` with every reference to a `hidden` target reading `label` and without its alias. */
export const maskHiddenRefs = (
  doc: JsonNode,
  hidden: ReadonlySet<string>,
  label: string,
): JsonNode =>
  hidden.size === 0
    ? doc
    : relabelRefs(doc, (ref) => (hidden.has(ref.id) ? { label, alias: null } : undefined))

const sliceDoc = (content: Fragment): JsonNode => ({
  type: "doc",
  content: content.toJSON() as JsonNode[],
})

const sliceWith = (slice: Slice, doc: JsonNode, schema: Schema): Slice =>
  new Slice(Fragment.fromJSON(schema, doc.content ?? []), slice.openStart, slice.openEnd)

interface RestrictedClipboardOptions {
  readonly queryClient: QueryClient | null
}

/**
 * Copy, cut and drag out of the editor write hidden references as "Restricted item" (text, HTML
 * and the slice ProseMirror keeps for a drag). Pasting or dropping them back into the same editor
 * puts back what the text held there (the labels this editor copied, or those of another reference
 * to the same target in it), so a copy, cut or move does not rename the link for everyone else.
 * Nothing leaves the editor: other editors keep the placeholder, which the server replaces where
 * it stores the text.
 */
export const RestrictedClipboard = Extension.create<RestrictedClipboardOptions>({
  name: "restrictedClipboard",
  // Ahead of Tiptap's clipboard text serializer, which reads the selection, not the copied slice.
  priority: 1000,

  addOptions() {
    return { queryClient: null }
  },

  addProseMirrorPlugins() {
    const { queryClient } = this.options
    if (queryClient === null) return []
    /** What this editor's copies masked, by target id; kept for pasting back in place. */
    const copied = new Map<string, ReadonlyArray<RefLabel>>()
    return [
      new Plugin({
        key: new PluginKey("restrictedClipboard"),
        props: {
          transformCopied: (slice, view) => {
            const doc = sliceDoc(slice.content)
            const hidden = hiddenRefIds(queryClient, doc)
            if (hidden.size === 0) return slice
            for (const [id, labels] of refLabels(doc)) if (hidden.has(id)) copied.set(id, labels)
            return sliceWith(
              slice,
              maskHiddenRefs(doc, hidden, t`Restricted item`),
              view.state.schema,
            )
          },
          // The text of the slice `transformCopied` returned, with each node's `renderText`.
          clipboardTextSerializer: (slice, view) => {
            const serializers = getTextSerializersFromSchema(view.state.schema)
            return slice.content.textBetween(
              0,
              slice.content.size,
              "\n\n",
              (leaf) =>
                serializers[leaf.type.name]?.({
                  node: leaf,
                  pos: 0,
                  parent: leaf,
                  index: 0,
                  range: { from: 0, to: 0 },
                }) ?? "",
            )
          },
          transformPasted: (slice, view) => {
            const doc = sliceDoc(slice.content)
            const ids = privateRefIds(doc)
            if (ids.length === 0) return slice
            const inPlace = refLabels(view.state.doc.toJSON() as JsonNode)
            const restored = relabelRefs(doc, (ref, occurrence) => {
              const before = copied.get(ref.id) ?? inPlace.get(ref.id)
              if (before === undefined || !isHidden(queryClient, ref.id)) return undefined
              return before[Math.min(occurrence, before.length - 1)]
            })
            return restored === doc ? slice : sliceWith(slice, restored, view.state.schema)
          },
        },
      }),
    ]
  },
})

/** `RestrictedClipboard` for an editor in this tree. */
export const useRestrictedClipboard = () => {
  const queryClient = useQueryClient()
  return useMemo(() => RestrictedClipboard.configure({ queryClient }), [queryClient])
}

const htmlOf = (doc: JsonNode): string => {
  const node = editorSchema.nodeFromJSON(doc)
  const holder = document.createElement("div")
  holder.append(DOMSerializer.fromSchema(editorSchema).serializeFragment(node.content))
  return holder.innerHTML
}

/**
 * Copy as Markdown: portable Markdown as plain text, with the same content as HTML beside it, so
 * pasting into an editor of this app keeps every link by id. Hidden references read "Restricted
 * item" in both. Confirms with a toast.
 */
export const useCopyMarkdown = () => {
  const queryClient = useQueryClient()
  return async (doc: JsonNode): Promise<void> => {
    const masked = maskHiddenRefs(
      doc,
      await resolveHiddenRefIds(queryClient, doc),
      t`Restricted item`,
    )
    const markdown = toMarkdown(masked)
    try {
      if (typeof ClipboardItem === "function" && typeof navigator.clipboard.write === "function") {
        await navigator.clipboard.write([
          new ClipboardItem({
            "text/plain": new Blob([markdown], { type: "text/plain" }),
            "text/html": new Blob([htmlOf(masked)], { type: "text/html" }),
          }),
        ])
      } else {
        await navigator.clipboard.writeText(markdown)
      }
      toast.success(t`Copied as Markdown`)
    } catch {
      toast.error(t`Could not copy`)
    }
  }
}

/** Plain text of rich text as its reader sees it: hidden references read "Restricted item". */
export const readerText = async (queryClient: QueryClient, doc: JsonNode): Promise<string> => {
  const masked = maskHiddenRefs(
    doc,
    await resolveHiddenRefIds(queryClient, doc),
    t`Restricted item`,
  )
  return getText(editorSchema.nodeFromJSON(masked), {
    blockSeparator: "\n\n",
    textSerializers: getTextSerializersFromSchema(editorSchema),
  }).trim()
}
