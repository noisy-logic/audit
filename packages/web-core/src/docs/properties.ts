/**
 * A doc's properties, as Obsidian's: typed values (text, number, date, checkbox, list, link), its
 * tags (the `tags` list, which the server indexes with the text's `#tags`) and its aliases. Each
 * edit sends the whole set with one property changed, over the version it was read at; the answer
 * updates the doc in the cache.
 */
import type {
  DocDetail,
  DocNode,
  DocProperties,
  DocPropertyType,
  DocPropertyValue,
} from "@audit/domain/docs/schema"
import type { DocId, UserId } from "@audit/domain/ids"
import type { QueryClient } from "@tanstack/query-core"
import { callApi } from "../api.ts"
import { mutationOptions } from "../query.ts"
import { joinLines, saveText, type TextBase } from "../text-conflict.ts"
import { docKeys, docQuery } from "./queries.ts"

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

/** One property changed (`null` removes it), over the value its editing started from. */
export interface PropertyEdit {
  readonly docId: DocId
  readonly name: string
  readonly value: DocPropertyValue | null
  readonly from: TextBase<DocPropertyValue | null>
}

export const sameProperty = (a: DocPropertyValue | null, b: DocPropertyValue | null): boolean =>
  JSON.stringify(a) === JSON.stringify(b)

/** "Keep both" for a property: their text then mine, both lists' items; else mine. */
export const bothProperties = (
  theirs: DocPropertyValue | null,
  mine: DocPropertyValue | null,
): DocPropertyValue | null => {
  if (theirs?.type === "text" && mine?.type === "text") {
    return { type: "text", value: joinLines(theirs.value, mine.value) }
  }
  if (theirs?.type === "list" && mine?.type === "list") {
    return { type: "list", value: [...new Set([...theirs.value, ...mine.value])] }
  }
  return mine
}

/**
 * Saves one property. The server keeps the whole set, so the set sent is the one last read with
 * this property changed: someone else's change to another property stays, and a change of theirs
 * to this one is a `TextConflict` the person chooses on.
 */
export const setPropertyMutation = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: async (edit: PropertyEdit): Promise<DocNode | undefined> => {
      let properties =
        queryClient.getQueryData<DocDetail>(docKeys.doc(edit.docId))?.properties ?? {}
      return saveText({
        base: edit.from,
        mine: edit.value,
        same: sameProperty,
        send: (value, version) => {
          const { [edit.name]: _old, ...rest } = properties
          return callApi((api) =>
            api.docs.setProperties({
              params: { docId: edit.docId },
              payload: {
                properties: value === null ? rest : { ...rest, [edit.name]: value },
                ...(version === undefined ? {} : { version }),
              },
            }),
          )
        },
        latest: async () => {
          const doc = await queryClient.fetchQuery({ ...docQuery(edit.docId), staleTime: 0 })
          properties = doc.properties
          return { value: doc.properties[edit.name] ?? null, version: doc.version }
        },
      })
    },
    onSuccess: (node) => {
      if (node !== undefined) keep(queryClient, node)
      void queryClient.invalidateQueries({ queryKey: ["tags"] })
    },
  })

const DAY_MS = 86_400_000

type Reviewed = Pick<DocNode, "reviewEveryDays" | "verifiedAt" | "createdAt">

/**
 * When the doc's next review is due: the interval after it was last verified, or after it was
 * created if it never was (as the server counts); `null` with review off.
 */
export const reviewDue = (doc: Reviewed): Date | null =>
  doc.reviewEveryDays === null
    ? null
    : new Date(new Date(doc.verifiedAt ?? doc.createdAt).getTime() + doc.reviewEveryDays * DAY_MS)

/**
 * Freshness review: off without an interval, due once `reviewDue` has passed, current otherwise.
 * The owner is notified once it is due.
 */
export const reviewState = (doc: Reviewed, now: number): "off" | "due" | "current" => {
  const due = reviewDue(doc)
  if (due === null) return "off"
  return due.getTime() <= now ? "due" : "current"
}

/** Sets how often the doc is reviewed (`null` turns review off) and who is asked to. */
export const setReviewMutation = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: (input: {
      readonly docId: DocId
      readonly reviewEveryDays: number | null
      readonly ownerUserId: UserId | null
    }) =>
      callApi((api) =>
        api.docs.setReview({
          params: { docId: input.docId },
          payload: { reviewEveryDays: input.reviewEveryDays, ownerUserId: input.ownerUserId },
        }),
      ),
    onSuccess: (node) => keep(queryClient, node),
  })

/** Marks the doc verified now, which starts its review interval again. */
export const verifyMutation = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: (docId: DocId) => callApi((api) => api.docs.verify({ params: { docId } })),
    onSuccess: (node) => keep(queryClient, node),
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
