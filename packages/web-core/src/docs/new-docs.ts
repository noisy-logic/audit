/**
 * Notes that do not start blank, all placed in folders: today's daily note (in the person's or
 * the project's "Daily notes" folder, which the server creates), a note from a template and a
 * Markdown file imported, both in the folder the explorer chose (`newItemParent`), and a vault
 * imported under a folder.
 */
import type { QueryClient } from "@tanstack/query-core"
import type { DocNode, DocTree } from "@audit/domain/docs/schema"
import type { EntityId, ProjectId } from "@audit/domain/ids"
import { clockVars } from "@audit/editor/template-vars"
import { callApi } from "../api.ts"
import { docHref } from "../entity-links.ts"
import { mutationOptions, queryOptions } from "../query.ts"
import { uploadVault } from "../upload.ts"
import { editTrees } from "./explorer-mutations.ts"

/** Today (`YYYY-MM-DD`) in the person's time zone. */
export const todayIn = (timezone: string): string => clockVars(new Date(), timezone).date

export const dailySettingQuery = (projectId: ProjectId) =>
  queryOptions({
    queryKey: ["daily-notes", projectId] as const,
    queryFn: () => callApi((api) => api.docs.dailySetting({ params: { projectId } })),
  })

/**
 * Puts a doc the server just made into the cached trees. When its folder is not in them (the
 * "Daily notes" folder made with the first daily note, a folder made by an import), the trees are
 * fetched again instead.
 */
export const placeNewDoc = (queryClient: QueryClient, doc: DocNode): void => {
  editTrees(queryClient, { type: "put", nodes: [doc] })
  const placed = queryClient
    .getQueriesData<DocTree>({ queryKey: ["docs"] })
    .some(([, tree]) => tree?.docs.some((node) => node.id === doc.id) === true)
  if (!placed) void queryClient.invalidateQueries({ queryKey: ["docs"] })
}

export interface OpenDailyInput {
  readonly date: string
  /** The project's shared daily note; omitted for the person's own. */
  readonly projectId?: ProjectId | undefined
}

/** Opens (creating it from the daily template when needed) the daily note of a day. */
export const openDailyNoteMutation = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: (input: OpenDailyInput) =>
      callApi((api) =>
        api.docs.openDaily({
          payload: {
            date: input.date,
            ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
          },
        }),
      ),
    onSuccess: (doc) => placeNewDoc(queryClient, doc),
  })

/** Where a new note opens: with `template`, the editor fills the empty note from it. */
export const newDocHref = (
  docId: string,
  projectSlug: string | null,
  template: string | null,
): string =>
  template === null || template === "blank"
    ? docHref(docId, projectSlug)
    : `${docHref(docId, projectSlug)}?template=${encodeURIComponent(template)}`

export interface ImportMarkdownInput {
  readonly file: File
  /** The folder, project or space the note goes in. */
  readonly parentId: EntityId
}

/**
 * Imports a Markdown file as a note in a folder, titled after the file. The answer lists what
 * its front matter could not carry over.
 */
export const importMarkdownMutation = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: async (input: ImportMarkdownInput) => {
      const markdown = await input.file.text()
      const title = input.file.name.replace(/\.(md|markdown)$/i, "")
      return callApi((api) =>
        api.docs.import({
          payload: { parentId: input.parentId, markdown, ...(title === "" ? {} : { title }) },
        }),
      )
    },
    onSuccess: (doc) => placeNewDoc(queryClient, doc),
  })

export interface ImportVaultInput {
  readonly file: File
  /** The folder, project or space the vault's folders and notes go in. */
  readonly parentId: EntityId
}

/** Starts importing an Obsidian vault under a folder; its progress is `api.docs.vaultImport`. */
export const importVaultMutation = () =>
  mutationOptions({
    mutationFn: (input: ImportVaultInput) => uploadVault(input.file, input.parentId),
  })
