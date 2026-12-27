/**
 * The global graph of a project or the whole workspace, filterable by type, tag, folder and date.
 * Filters live in the URL, so a filtered graph can be shared and survives reloads.
 */
import { useLingui } from "@lingui/react/macro"
import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { DEFAULT_GRAPH_TYPES, type GraphNodeType } from "@audit/domain/graph/schema"
import type { DocId, ProjectId } from "@audit/domain/ids"
import { Settings2 } from "lucide-react"
import { Button } from "@audit/ui/button.tsx"
import { Checkbox } from "@audit/ui/checkbox.tsx"
import { DateField } from "@audit/ui/date-field.tsx"
import { Input } from "@audit/ui/input.tsx"
import { Label } from "@audit/ui/label.tsx"
import { Select } from "@audit/ui/select.tsx"
import { EmptyState, ErrorMessage, LoadingRows } from "../feedback.tsx"
import { docTreeQuery } from "@audit/web-core/docs/queries"
import { GraphView } from "./graph-view.tsx"
import {
  type GraphSearch,
  searchDay as day,
  searchText as text,
} from "@audit/web-core/graph/search"
import { graphQuery } from "@audit/web-core/graph/queries"

export const GRAPH_TYPES: ReadonlyArray<GraphNodeType> = [
  "doc",
  "task",
  "event",
  "user",
  "channel",
  "file",
  "tag",
]

const ALL = "all"

export function GlobalGraph({
  projectId,
  search,
  onSearchChange,
  label,
}: {
  readonly projectId: ProjectId | null
  readonly search: GraphSearch
  readonly onSearchChange: (patch: Partial<GraphSearch>) => void
  readonly label: string
}) {
  const { t } = useLingui()
  const [tagDraft, setTagDraft] = useState(search.tag ?? "")
  // Open on wide screens, as Obsidian's; on a phone the panel would cover the graph.
  const [settingsOpen, setSettingsOpen] = useState(
    () => window.matchMedia("(min-width: 768px)").matches,
  )
  const docs = useQuery(docTreeQuery(projectId))
  const graph = useQuery(
    graphQuery({
      ...(projectId === null ? {} : { projectId }),
      ...(search.types === undefined ? {} : { types: search.types }),
      ...(search.tag === undefined ? {} : { tag: search.tag }),
      ...(search.folder === undefined ? {} : { folder: search.folder as DocId }),
      ...(search.from === undefined ? {} : { from: search.from }),
      ...(search.to === undefined ? {} : { to: search.to }),
    }),
  )
  const selected = (search.types ?? DEFAULT_GRAPH_TYPES.join(",")).split(",")
  const toggle = (type: GraphNodeType, on: boolean) => {
    const next = GRAPH_TYPES.filter((entry) => (entry === type ? on : selected.includes(entry)))
    onSearchChange({ types: next.length === 0 ? type : next.join(",") })
  }
  const parents = new Set((docs.data ?? []).map((doc) => doc.parentId as string))
  const folders = (docs.data ?? []).filter((doc) => parents.has(doc.id))
  const typeLabel: Record<GraphNodeType, string> = {
    doc: t`Docs`,
    task: t`Tasks`,
    event: t`Events`,
    user: t`People`,
    channel: t`Channels`,
    file: t`Files`,
    tag: t`Tags`,
  }

  const filters = (
    <form
      id="graph-settings"
      aria-label={t`Graph filters`}
      className="space-y-4 text-sm"
      onSubmit={(event) => {
        event.preventDefault()
        onSearchChange({ tag: text(tagDraft) })
      }}
    >
      <fieldset className="space-y-2">
        <legend className="text-xs font-medium uppercase text-fg-muted">{t`Show`}</legend>
        {GRAPH_TYPES.map((type) => (
          <div key={type} className="flex items-center gap-2">
            <Checkbox
              id={`graph-type-${type}`}
              checked={selected.includes(type)}
              onCheckedChange={(checked) => toggle(type, checked === true)}
            />
            <Label htmlFor={`graph-type-${type}`}>{typeLabel[type]}</Label>
          </div>
        ))}
      </fieldset>
      <div className="space-y-1">
        <Label htmlFor="graph-tag">{t`Tag`}</Label>
        <Input
          id="graph-tag"
          value={tagDraft}
          placeholder={t`area/sub-tag`}
          onChange={(event) => setTagDraft(event.target.value)}
          onBlur={() => onSearchChange({ tag: text(tagDraft) })}
        />
      </div>
      <div className="space-y-1">
        <Label htmlFor="graph-folder">{t`Folder`}</Label>
        <Select
          value={search.folder ?? ALL}
          onValueChange={(value) => onSearchChange({ folder: value === ALL ? undefined : value })}
          id="graph-folder"
          className="w-full"
          options={[
            { value: ALL, label: t`All folders` },
            ...folders.map((doc) => ({ value: doc.id, label: doc.title })),
          ]}
        />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <Label htmlFor="graph-from">{t`Updated from`}</Label>
          <DateField
            id="graph-from"
            clearable
            max={search.to ?? ""}
            value={search.from ?? ""}
            onValueChange={(value) => onSearchChange({ from: day(value) })}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="graph-to">{t`Updated to`}</Label>
          <DateField
            id="graph-to"
            clearable
            min={search.from ?? ""}
            value={search.to ?? ""}
            onValueChange={(value) => onSearchChange({ to: day(value) })}
          />
        </div>
      </div>
    </form>
  )

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <section aria-label={label} className="relative min-h-0 flex-1">
        {graph.isPending ? (
          <div className="p-6">
            <LoadingRows rows={6} />
          </div>
        ) : graph.isError ? (
          <ErrorMessage error={graph.error} />
        ) : graph.data.nodes.length === 0 ? (
          <div className="p-6">
            <EmptyState
              title={t`Nothing to show.`}
              description={t`No docs, tasks or events match these filters.`}
            />
          </div>
        ) : (
          <GraphView data={graph.data} label={label} fill />
        )}
      </section>
      <div className="absolute end-3 top-3 z-10 flex max-h-[calc(100%-1.5rem)] w-72 flex-col items-end gap-2">
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          aria-label={t`Graph settings`}
          aria-expanded={settingsOpen}
          aria-controls="graph-settings"
          className="bg-surface/90 backdrop-blur"
          onClick={() => setSettingsOpen(!settingsOpen)}
        >
          <Settings2 aria-hidden="true" />
        </Button>
        {settingsOpen && (
          <div className="w-full overflow-y-auto rounded-lg border border-hairline bg-surface/95 p-3 shadow-md backdrop-blur">
            {filters}
          </div>
        )}
      </div>
    </div>
  )
}
