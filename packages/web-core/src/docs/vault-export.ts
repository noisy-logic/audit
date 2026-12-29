import { t } from "@lingui/core/macro"
import type { ExportFormat, MarkdownMode } from "@audit/domain/docs/schema"
import type { DocId, EntityId } from "@audit/domain/ids"
import { callApi } from "../api.ts"
import { errorKind } from "../errors.ts"
import { toast } from "../toast.ts"
import { responseError } from "../upload.ts"

/**
 * Downloads a vault `.zip`: a folder with what is inside it, one doc, or a project's docs (`rootId`), or without one the
 * whole workspace. POST keeps the export (and its trail row) out of cross-site navigations; the zip
 * is saved from an object URL under the name the server gives it.
 */
const downloadVault = async (rootId: EntityId | null, mode: MarkdownMode) => {
  const query = new URLSearchParams(rootId === null ? { mode } : { rootId, mode })
  const response = await fetch(`/api/vault/export?${query}`, {
    method: "POST",
    credentials: "same-origin",
  })
  if (!response.ok) throw await responseError(response)
  const disposition = response.headers.get("content-disposition") ?? ""
  const name = /filename="?([^";]+)"?/i.exec(disposition)?.[1]
  save(await response.blob(), name ?? "vault.zip")
}

const save = (blob: Blob, name: string) => {
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = name
  link.click()
  URL.revokeObjectURL(url)
}

/**
 * Downloads one doc as portable Markdown (for Obsidian and other tools) or as HTML, named after
 * its title.
 */
export const exportDoc = (docId: DocId, title: string, format: ExportFormat): void => {
  const request =
    format === "md"
      ? callApi((api) => api.docs.exportMarkdown({ params: { docId }, query: {} }))
      : callApi((api) => api.docs.exportHtml({ params: { docId } }))
  request.then(
    (body) =>
      save(
        new Blob([body], { type: format === "md" ? "text/markdown" : "text/html" }),
        // Characters file systems refuse become `-`.
        `${title.replace(/[\\/:*?"<>|]+/g, "-").trim() || "doc"}.${format}`,
      ),
    () => toast({ tone: "error", title: t`Could not export the doc.` }),
  )
}

let exports = 0

/**
 * Exports as a vault, with a notice while it is prepared that turns into the outcome. `portable`
 * writes plain Obsidian Markdown, `lossless` keeps what an audit re-import needs.
 */
export const exportVault = (rootId: EntityId | null, mode: MarkdownMode): void => {
  const id = `vault-export-${exports++}`
  toast({ id, title: t`Preparing the vault…`, duration: Number.POSITIVE_INFINITY })
  downloadVault(rootId, mode).then(
    () => toast({ id, title: t`Vault downloaded.`, tone: "success" }),
    (error: unknown) =>
      toast({
        id,
        tone: "error",
        title:
          errorKind(error) === "forbidden"
            ? t`You don't have permission to do that.`
            : t`Could not export the vault.`,
      }),
  )
}
