/**
 * A doc's properties, as Obsidian's: typed values (text, number, date, checkbox, list, link), its
 * tags (the `tags` list, which the server indexes with the text's `#tags`) and its aliases. Each
 * edit replaces the whole set; the answer updates the doc in the cache.
 */
import type {
  DocDetail,
  DocNode,
  DocProperties,
  DocPropertyType,
  DocPropertyValue,
} from "@audit/domain/docs/schema"
import type { DocId } from "@audit/domain/ids"
import type { QueryClient } from "@tanstack/query-core"
import { callApi } from "../api.ts"
import { mutationOptions } from "../query.ts"
import { docKeys } from "./queries.ts"

/** The property the server reads tags from (and front matter's `tags`). */
export const TAGS_PROPERTY = "tags"

export const PROPERTY_TYPES: ReadonlyArray<Exclude<DocPropertyType, "link">> = [
  "text",
  "number",
  "date",
  "checkbox",
  "list",
]

/** A property name the server takes: letters, digits, spaces, `_` and `-`, up to 64. */
export const validPropertyName = (name: string): boolean =>
  /^[\p{L}\p{N}][\p{L}\p{N} _-]{0,63}$/u.test(name)

/** The value a new property of `type` starts with. */
export const emptyProperty = (
  type: Exclude<DocPropertyType, "link">,
  today: string,
): DocPropertyValue => {
  switch (type) {
    case "text":
      return { type, value: "" }
    case "number":
      return { type, value: 0 }
    case "date":
      return { type, value: today }
    case "checkbox":
      return { type, value: false }
    case "list":
      return { type, value: [] }
  }
}

/** The doc's tags from its properties, without the `#`. */
export const propertyTags = (properties: DocProperties): ReadonlyArray<string> => {
  const tags = properties[TAGS_PROPERTY]
  return tags?.type === "list" ? tags.value : []
}

const keep = (queryClient: QueryClient, node: DocNode) =>
  queryClient.setQueryData<DocDetail>(docKeys.doc(node.id), (current) =>
    current === undefined ? current : { ...current, ...node },
  )

export const setPropertiesMutation = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: (input: { readonly docId: DocId; readonly properties: DocProperties }) =>
      callApi((api) =>
        api.docs.setProperties({
          params: { docId: input.docId },
          payload: { properties: input.properties },
        }),
      ),
    onSuccess: (node) => {
      keep(queryClient, node)
      void queryClient.invalidateQueries({ queryKey: ["tags"] })
    },
  })

export const setAliasesMutation = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: (input: { readonly docId: DocId; readonly aliases: ReadonlyArray<string> }) =>
      callApi((api) =>
        api.docs.setAliases({
          params: { docId: input.docId },
          payload: { aliases: input.aliases },
        }),
      ),
    onSuccess: (node) => keep(queryClient, node),
  })
