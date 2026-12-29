/**
 * The bar under a doc, as in Obsidian: its view (Read, Edit, Source), word and character counts,
 * whether the server has every edit, and the other docs whose edits still wait in this tab.
 */
import type { DocId } from "@audit/domain/ids"
import { cx } from "@audit/kit/recipes.ts"
import { Menu } from "@audit/kit/menu"
import type { TextStats } from "@audit/web-core/docs/stats"
import type { SyncState } from "@audit/web-core/docs/sync-state"
import {
  otherUnsyncedTitles,
  subscribeUnsynced,
  unsyncedSnapshot,
} from "@audit/web-core/docs/unsynced-docs"
import { plural, t } from "@lingui/core/macro"
import BookOpen from "lucide-solid/icons/book-open"
import Cloud from "lucide-solid/icons/cloud"
import CloudOff from "lucide-solid/icons/cloud-off"
import CloudUpload from "lucide-solid/icons/cloud-upload"
import FileCode from "lucide-solid/icons/file-code"
import PencilLine from "lucide-solid/icons/pencil-line"
import RefreshCw from "lucide-solid/icons/refresh-cw"
import TriangleAlert from "lucide-solid/icons/triangle-exclamation-point"
import { createSignal, onCleanup, Show, type JSX } from "solid-js"
import { Dynamic } from "solid-js/web"

export type DocView = "read" | "edit" | "source"

export interface StatusBarProps {
  readonly docId: DocId
  /** Its view; none while the doc is not loaded. */
  readonly view?: DocView
  /** Views the person may switch to; one for readers who cannot write. */
  readonly views?: ReadonlyArray<DocView>
  readonly onView?: (view: DocView) => void
  readonly sync: SyncState
  readonly stats?: TextStats
}

const viewLabel = (view: DocView): string =>
  view === "read" ? t`Read` : view === "source" ? t`Source` : t`Edit`

const viewIcon = (view: DocView) =>
  view === "read" ? BookOpen : view === "source" ? FileCode : PencilLine

export const syncLabel = (state: SyncState): string => {
  switch (state) {
    case "connecting":
      return t`Connecting…`
    case "saving":
      return t`Saving…`
    case "synced":
      return t`All changes saved`
    case "offline":
      return t`Offline: your edits are kept in this tab and sync when you reconnect`
    case "unsaved":
      return t`Your latest changes were not saved`
  }
}

const item =
  "inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-fg-muted pointer-coarse:min-h-11"

export const StatusBar = (props: StatusBarProps) => {
  // Docs left with edits this tab still holds: they sync on their own once the connection is back.
  const [held, setHeld] = createSignal(unsyncedSnapshot())
  onCleanup(subscribeUnsynced(() => setHeld(unsyncedSnapshot())))
  const others = () => {
    held()
    return otherUnsyncedTitles(props.docId)
  }
  const othersLabel = () =>
    plural(others().length, {
      one: "# other doc waiting to sync",
      other: "# other docs waiting to sync",
    })
  // Every key typed turns the state to saving and back: the icons are drawn once and swapped, so a
  // keystroke does not build two SVGs.
  const syncIcons: Readonly<Record<SyncState, JSX.Element>> = {
    synced: <Cloud aria-hidden="true" class="size-3.5" />,
    offline: <CloudOff aria-hidden="true" class="size-3.5" />,
    unsaved: <TriangleAlert aria-hidden="true" class="size-3.5 text-danger" />,
    saving: <CloudUpload aria-hidden="true" class="size-3.5" />,
    connecting: <RefreshCw aria-hidden="true" class="size-3.5" />,
  }

  return (
    <section
      aria-label={t`Status bar`}
      class="flex min-h-7 shrink-0 flex-wrap items-center justify-end gap-x-1 px-2 text-xs text-fg-subtle tabular-nums print:hidden"
    >
      <Show when={props.view}>
        {(current) => (
          <Show
            when={(props.views ?? []).length > 1}
            fallback={
              <span class={item}>
                <Dynamic component={viewIcon(current())} aria-hidden="true" class="size-3.5" />
                {viewLabel(current())}
              </span>
            }
          >
            <Menu
              placement="top-end"
              entries={[
                {
                  type: "radio",
                  value: current(),
                  closeOnSelect: true,
                  options: (props.views ?? []).map((view) => ({
                    value: view,
                    label: viewLabel(view),
                  })),
                  onChange: (value) => {
                    const found = props.views?.find((view) => view === value)
                    if (found !== undefined) props.onView?.(found)
                  },
                },
              ]}
              trigger={(trigger) => (
                <button
                  {...trigger}
                  type="button"
                  class={cx(
                    item,
                    "hover:bg-tint hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus",
                  )}
                  aria-label={t`View: ${viewLabel(current())}`}
                >
                  <Dynamic component={viewIcon(current())} aria-hidden="true" class="size-3.5" />
                  {viewLabel(current())}
                </button>
              )}
            />
          </Show>
        )}
      </Show>
      <Show when={props.stats}>
        {(stats) => (
          <>
            <span class={cx(item, "max-sm:hidden")}>
              {plural(stats().words, { one: "# word", other: "# words" })}
            </span>
            <span class={cx(item, "max-md:hidden")}>
              {plural(stats().characters, { one: "# character", other: "# characters" })}
            </span>
          </>
        )}
      </Show>
      <output class={item} aria-label={syncLabel(props.sync)} title={syncLabel(props.sync)}>
        {syncIcons[props.sync]}
        <Show when={props.sync === "offline" || props.sync === "unsaved"}>
          <span aria-hidden="true" class={props.sync === "unsaved" ? "text-danger" : undefined}>
            {props.sync === "offline" ? t`Offline` : t`Not saved`}
          </span>
        </Show>
      </output>
      <Show when={others().length > 0}>
        <span class={item} title={`${othersLabel()}: ${others().join(", ")}`}>
          <CloudOff aria-hidden="true" class="size-3.5" />
          {othersLabel()}
          <span class="sr-only">: {others().join(", ")}</span>
        </span>
      </Show>
    </section>
  )
}
