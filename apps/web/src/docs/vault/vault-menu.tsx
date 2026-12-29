/**
 * The explorer's vault tools: import an Obsidian vault into the project or the space, export it as
 * one (entries of the explorer's menu), and an Export submenu on each folder and doc.
 */
import type { EntityId } from "@audit/domain/ids"
import type { MenuEntry } from "@audit/kit/menu"
import { exportVault } from "@audit/web-core/docs/vault-export"
import { t } from "@lingui/core/macro"
import { createSignal, lazy, Show, Suspense, type JSX } from "solid-js"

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
}

/** The vault's entries for the explorer's menu, and the import dialog they open. */
export const useVaultTools = (
  props: VaultToolsProps,
): { readonly entries: () => ReadonlyArray<MenuEntry>; readonly dialog: JSX.Element } => {
  const [importing, setImporting] = createSignal(false)
  const entries = (): ReadonlyArray<MenuEntry> => [
    {
      type: "group",
      label: t`Vault import and export`,
      entries: [
        ...(props.writable
          ? [{ label: t`Import vault…`, onSelect: () => setImporting(true) }]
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
    <Show when={importing()}>
      {/* Its own boundary waits for the dialog's code: the one above holds the explorer. */}
      <Suspense>
        <VaultImportDialog
          open={importing()}
          onOpenChange={setImporting}
          parentId={props.scopeId}
          projectSlug={props.projectSlug}
        />
      </Suspense>
    </Show>
  )
  return { entries, dialog }
}
/** A folder's or doc's Export submenu: it and what is inside it, as a vault. */
export const exportEntries = (id: EntityId): ReadonlyArray<MenuEntry> => [
  {
    type: "submenu",
    label: t`Export`,
    entries: [
      { label: t`Obsidian vault (.zip)`, onSelect: () => exportVault(id, "portable") },
      {
        label: t`Lossless vault for re-import (.zip)`,
        onSelect: () => exportVault(id, "lossless"),
      },
    ],
  },
]
