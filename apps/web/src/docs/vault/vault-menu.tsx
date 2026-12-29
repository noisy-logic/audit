/**
 * The explorer's import and export tools: import an Obsidian vault or a Markdown file into the
 * project or the space, export it as a vault (entries of the explorer's menu), and an Export
 * submenu on each folder and doc.
 */
import type { DocId, EntityId } from "@audit/domain/ids"
import type { MenuEntry } from "@audit/kit/menu"
import { importMarkdownMutation } from "@audit/web-core/docs/new-docs"
import { exportDoc, exportVault } from "@audit/web-core/docs/vault-export"
import type { ExplorerItem } from "@audit/web-core/docs/tree"
import { toast } from "@audit/web-core/toast"
import { t } from "@lingui/core/macro"
import { useMutation, useQueryClient } from "@tanstack/solid-query"
import { createSignal, Show, Suspense, type JSX } from "solid-js"
import { lazy } from "../../lib/lazy.ts"

const VaultImportDialog = lazy(() =>
  import("./import-dialog.tsx").then((module) => ({ default: module.VaultImportDialog })),
)

export interface VaultToolsProps {
  /** The project or the space the explorer shows. */
  readonly scopeId: EntityId
  /** `null` in the space, whose export is the whole workspace. */
  readonly projectId: EntityId | null
  readonly projectSlug: string | null
  /** The person may add docs here: import is offered. */
  readonly writable: boolean
  /** The folder a new doc goes in (the open doc's), for an imported Markdown file. */
  readonly newParent: () => EntityId
  /** Opens an imported doc in a tab of its own. */
  readonly openImported: (id: DocId) => void
}

/** The tools' entries for the explorer's menu, and the dialog and file field they use. */
export const useVaultTools = (
  props: VaultToolsProps,
): {
  readonly entries: () => ReadonlyArray<MenuEntry>
  /** Opens the vault import into a folder of the explorer. */
  readonly importInto: (folderId: EntityId) => void
  readonly dialog: JSX.Element
} => {
  const queryClient = useQueryClient()
  // The folder, project or space a vault import goes in while its dialog is open.
  const [importing, setImportingNow] = createSignal<EntityId | null>(null)
  // The dialog's code loads after the menu has gone: what opened it is noted at the pick, the
  // menu's button for a menu's item, and takes focus back when it closes.
  let opener: HTMLElement | null = null
  const setImporting = (folderId: EntityId | null) => {
    if (folderId === null) {
      const back = opener
      opener = null
      requestAnimationFrame(() => {
        if (back?.isConnected === true) back.focus()
      })
    } else {
      const active = document.activeElement
      const trigger = active?.closest("[role=menu]")?.getAttribute("aria-labelledby")
      opener =
        (trigger === null || trigger === undefined ? null : document.getElementById(trigger)) ??
        (active instanceof HTMLElement && active !== document.body ? active : null)
    }
    setImportingNow(folderId)
  }
  const importMarkdown = useMutation(() => importMarkdownMutation(queryClient))
  let markdownInput: HTMLInputElement | undefined
  const importFile = (file: File) =>
    importMarkdown.mutate(
      { file, parentId: props.newParent() },
      {
        onSuccess: (doc) => {
          props.openImported(doc.id)
          // What the front matter could not carry over is said; the doc is there either way.
          if (doc.issues.length > 0) {
            const left = doc.issues.map((issue) => issue.subject).join(", ")
            toast({
              title: t`Imported “${doc.title}”`,
              description: t`Left out of its front matter: ${left}`,
              duration: Number.POSITIVE_INFINITY,
            })
          }
        },
        onError: () => toast({ tone: "error", title: t`The Markdown file could not be imported.` }),
      },
    )
  const entries = (): ReadonlyArray<MenuEntry> => [
    {
      type: "group",
      label: t`Import and export`,
      entries: [
        ...(props.writable
          ? [
              { label: t`Import Markdown file…`, onSelect: () => markdownInput?.click() },
              { label: t`Import vault…`, onSelect: () => setImporting(props.scopeId) },
            ]
          : []),
        {
          type: "submenu",
          label:
            props.projectId === null ? t`Export the workspace as a vault` : t`Export project vault`,
          entries: [
            {
              label: t`Obsidian vault (.zip)`,
              onSelect: () => exportVault(props.projectId, "portable"),
            },
            {
              label: t`Lossless vault for re-import (.zip)`,
              onSelect: () => exportVault(props.projectId, "lossless"),
            },
          ],
        },
      ],
    },
  ]
  const dialog = (
    <>
      <input
        ref={(element) => {
          markdownInput = element
        }}
        type="file"
        accept=".md,.markdown,text/markdown"
        tabIndex={-1}
        aria-hidden="true"
        class="sr-only"
        data-testid="markdown-import"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ""
          if (file !== undefined) importFile(file)
        }}
      />
      {/* Its own boundary waits for the dialog's code: the one above holds the explorer. */}
      <Show when={importing()}>
        {(parentId) => (
          <Suspense>
            <VaultImportDialog
              open
              onOpenChange={(open) => {
                if (!open) setImporting(null)
              }}
              parentId={parentId()}
              projectSlug={props.projectSlug}
            />
          </Suspense>
        )}
      </Show>
    </>
  )
  return { entries, importInto: setImporting, dialog }
}

/**
 * A folder's or doc's Export submenu: a doc as one file (Markdown for Obsidian and other tools, or
 * HTML), and it with what is inside it as a vault.
 */
export const exportEntries = (item: {
  readonly kind: ExplorerItem["kind"]
  readonly id: EntityId
  readonly title: string
}): ReadonlyArray<MenuEntry> => [
  {
    type: "submenu",
    label: t`Export`,
    entries: [
      ...(item.kind === "doc"
        ? [
            {
              label: t`Markdown (.md)`,
              onSelect: () => exportDoc(item.id as DocId, item.title, "md"),
            },
            {
              label: t`HTML (.html)`,
              onSelect: () => exportDoc(item.id as DocId, item.title, "html"),
            },
            { type: "separator" as const },
          ]
        : []),
      { label: t`Obsidian vault (.zip)`, onSelect: () => exportVault(item.id, "portable") },
      {
        label: t`Lossless vault for re-import (.zip)`,
        onSelect: () => exportVault(item.id, "lossless"),
      },
    ],
  },
]
