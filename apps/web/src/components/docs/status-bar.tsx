import { useEffect, useState, useSyncExternalStore } from "react"
import { useLingui } from "@lingui/react/macro"
import { plural } from "@lingui/core/macro"
import { useQuery } from "@tanstack/react-query"
import {
  BookOpen,
  Cloud,
  CloudOff,
  CloudUpload,
  FileCode,
  Link2,
  Pencil,
  RefreshCw,
  TriangleAlert,
} from "lucide-react"
import type { Editor } from "@tiptap/core"
import type { DocId } from "@audit/domain/ids"
import {
  Menu,
  MenuContent,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "@audit/ui/menu.tsx"
import { backlinksQuery } from "@audit/web-core/docs/queries"
import { docStats, type TextStats } from "@audit/web-core/docs/stats"
import type { SyncState } from "@audit/web-core/docs/sync-state"
import {
  otherUnsyncedTitles,
  subscribeUnsynced,
  unsyncedSnapshot,
} from "@audit/web-core/docs/unsynced-docs"

export type DocView = "read" | "edit" | "source"

export interface Collaborator {
  readonly name: string
  readonly color: string
}

export interface StatusBarProps {
  readonly docId: DocId | null
  readonly editor: Editor | null
  readonly view: DocView
  /** Views the person may switch to; empty for read-only readers. */
  readonly views: ReadonlyArray<DocView>
  readonly onViewChange: (view: DocView) => void
  readonly presence: ReadonlyArray<Collaborator>
  readonly sync: SyncState
  /** Opens the backlinks view. */
  readonly onShowBacklinks: () => void
}

/** Recounts at most this often while someone types, so long docs stay fast to edit. */
const COUNT_DELAY_MS = 250

/** Word and character counts of the doc, or of the selection while there is one. */
const useStats = (editor: Editor | null): TextStats & { readonly selection: boolean } => {
  const [stats, setStats] = useState<TextStats & { readonly selection: boolean }>({
    words: 0,
    characters: 0,
    selection: false,
  })
  useEffect(() => {
    if (editor === null) return
    let timer: number | undefined
    const compute = () => {
      timer = undefined
      const { from, to, empty } = editor.state.selection
      const next = empty ? docStats(editor.state.doc) : docStats(editor.state.doc, from, to)
      setStats({ ...next, selection: !empty })
    }
    const schedule = () => {
      timer ??= window.setTimeout(compute, COUNT_DELAY_MS)
    }
    compute()
    editor.on("update", schedule)
    editor.on("selectionUpdate", schedule)
    return () => {
      editor.off("update", schedule)
      editor.off("selectionUpdate", schedule)
      window.clearTimeout(timer)
    }
  }, [editor])
  return stats
}

/**
 * The bar at the bottom of the workspace, as in Obsidian: backlinks of the active note, its view
 * (Read, Edit, Source), word and character counts, and the sync and collaborator state.
 */
export const StatusBar = ({
  docId,
  editor,
  view,
  views,
  onViewChange,
  presence,
  sync,
  onShowBacklinks,
}: StatusBarProps) => {
  const { t, i18n } = useLingui()
  const backlinks = useQuery({
    ...backlinksQuery(docId ?? ("" as DocId)),
    enabled: docId !== null,
  })
  const stats = useStats(editor)
  // Docs left with edits this tab still holds: they sync on their own once the connection is back.
  useSyncExternalStore(subscribeUnsynced, unsyncedSnapshot)
  const otherTitles = otherUnsyncedTitles(docId)
  const othersLabel = plural(otherTitles.length, {
    one: "# other doc waiting to sync",
    other: "# other docs waiting to sync",
  })
  const linkCount = backlinks.data?.reduce((sum, group) => sum + group.items.length, 0) ?? 0
  const number = (value: number) => new Intl.NumberFormat(i18n.locale).format(value)
  const viewLabel: Record<DocView, string> = {
    read: t`Read`,
    edit: t`Edit`,
    source: t`Source`,
  }
  const ViewIcon = view === "read" ? BookOpen : view === "source" ? FileCode : Pencil
  const syncLabel: Record<SyncState, string> = {
    connecting: t`Connecting…`,
    saving: t`Saving…`,
    synced: t`All changes saved`,
    offline: t`Offline: your edits are kept in this tab and sync when you reconnect`,
    unsaved: t`Your latest changes were not saved`,
  }
  const SyncIcon =
    sync === "synced"
      ? Cloud
      : sync === "offline"
        ? CloudOff
        : sync === "unsaved"
          ? TriangleAlert
          : sync === "saving"
            ? CloudUpload
            : RefreshCw
  const item =
    "inline-flex h-6 items-center gap-1 rounded px-1.5 text-fg-muted hover:bg-tint hover:text-fg focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none max-md:h-11"

  if (docId === null) return <div className="h-7 shrink-0 border-t border-hairline bg-recessed" />

  return (
    <section
      aria-label={t`Status bar`}
      className="flex h-7 shrink-0 items-center justify-end gap-1 border-t border-hairline bg-recessed px-2 text-xs tabular-nums print:hidden"
    >
      {presence.length > 0 && (
        <ul aria-label={t`Also here`} className="me-auto flex items-center -space-x-1">
          {presence.map((user, index) => (
            <li
              key={`${user.name}-${index}`}
              title={user.name}
              className="inline-flex size-5 items-center justify-center rounded-full border border-surface text-[10px] font-medium text-white"
              style={{ backgroundColor: user.color }}
            >
              <span aria-hidden="true">{user.name.slice(0, 1).toUpperCase()}</span>
              <span className="sr-only">{user.name}</span>
            </li>
          ))}
        </ul>
      )}
      <button type="button" className={item} onClick={onShowBacklinks}>
        <Link2 aria-hidden="true" className="size-3.5" />
        {linkCount === 1 ? t`1 backlink` : t`${number(linkCount)} backlinks`}
      </button>
      {views.length > 1 ? (
        <Menu>
          <MenuTrigger
            render={
              <button type="button" className={item} aria-label={t`View: ${viewLabel[view]}`} />
            }
          >
            <ViewIcon aria-hidden="true" className="size-3.5" />
            <span>{viewLabel[view]}</span>
          </MenuTrigger>
          <MenuContent side="top" align="end">
            <MenuRadioGroup
              value={view}
              onValueChange={(value) => {
                const found = views.find((option) => option === value)
                if (found !== undefined) onViewChange(found)
              }}
            >
              <MenuLabel>{t`View`}</MenuLabel>
              {views.map((option) => (
                <MenuRadioItem key={option} closeOnClick value={option}>
                  {viewLabel[option]}
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuContent>
        </Menu>
      ) : (
        <span className="inline-flex h-6 items-center gap-1 px-1.5 text-fg-muted">
          <ViewIcon aria-hidden="true" className="size-3.5" />
          {viewLabel[view]}
        </span>
      )}
      <span className="px-1.5 text-fg-muted" aria-live="off">
        {stats.selection
          ? t`${number(stats.words)} words selected`
          : stats.words === 1
            ? t`1 word`
            : t`${number(stats.words)} words`}
      </span>
      <span className="px-1.5 text-fg-muted max-sm:hidden">
        {stats.characters === 1 ? t`1 character` : t`${number(stats.characters)} characters`}
      </span>
      <output
        className="inline-flex h-6 items-center gap-1 px-1.5 text-fg-muted"
        title={syncLabel[sync]}
      >
        <SyncIcon aria-hidden="true" className="size-3.5" />
        {sync === "offline" ? (
          <>
            <span aria-hidden="true">{t`Offline`}</span>
            <span className="sr-only">{syncLabel[sync]}</span>
          </>
        ) : (
          <span className="sr-only">{syncLabel[sync]}</span>
        )}
      </output>
      {otherTitles.length > 0 && (
        <span
          className="inline-flex h-6 items-center gap-1 px-1.5 text-fg-muted"
          title={`${othersLabel}: ${otherTitles.join(", ")}`}
        >
          <CloudOff aria-hidden="true" className="size-3.5" />
          {othersLabel}
          <span className="sr-only">: {otherTitles.join(", ")}</span>
        </span>
      )}
    </section>
  )
}
