import { Trans, useLingui } from "@lingui/react/macro"
import { useState } from "react"
import type { CalendarSummary } from "@audit/domain/calendar/schema"
import { Button } from "@audit/ui/button.tsx"
import { Checkbox } from "@audit/ui/checkbox.tsx"
import { Input } from "@audit/ui/input.tsx"
import { Skeleton } from "@audit/ui/skeleton.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "@audit/ui/tooltip.tsx"
import { Plus } from "lucide-react"
import { toast } from "sonner"
import { useQuery } from "@tanstack/react-query"
import { projectsQuery } from "@audit/web-core/queries"
import { useCalendarMutations } from "../actions/calendar-actions.ts"
import { EntityActionsButton, EntityContextMenu } from "../actions/entity-menu.tsx"
import type { EntityTarget } from "../actions/types.ts"
import { ErrorMessage } from "../feedback.tsx"

/**
 * Calendar sidebar: visibility, colour, per-calendar actions and the task overlay toggle. While the
 * calendars load (`pending`), only placeholder rows show: the controls under the list come with
 * it, so they never move down when the rows arrive.
 */
export function CalendarList({
  calendars,
  pending,
  hidden,
  showTasks,
  onVisibleChange,
  onShowTasksChange,
  onNew,
  onEdit,
  onImport,
}: {
  readonly calendars: ReadonlyArray<CalendarSummary>
  readonly pending: boolean
  readonly hidden: ReadonlySet<string>
  readonly showTasks: boolean
  readonly onVisibleChange: (calendarId: string, visible: boolean) => void
  readonly onShowTasksChange: (show: boolean) => void
  readonly onNew: () => void
  readonly onEdit: (calendar: CalendarSummary) => void
  readonly onImport: (calendar: CalendarSummary) => void
}) {
  const { t } = useLingui()
  return (
    // One shrinkable column: nothing inside may push the list wider than its sidebar.
    <section
      aria-labelledby="calendar-list-title"
      className="grid grid-cols-[minmax(0,1fr)] content-start gap-4"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 id="calendar-list-title" className="min-w-0 truncate text-sm font-semibold">
          <Trans>Calendars</Trans>
        </h2>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button size="icon-sm" variant="ghost" aria-label={t`New calendar`} onClick={onNew} />
            }
          >
            <Plus aria-hidden="true" />
          </TooltipTrigger>
          <TooltipContent>{t`New calendar`}</TooltipContent>
        </Tooltip>
      </div>

      {pending ? (
        <ul aria-busy="true" className="grid gap-0.5">
          {Array.from({ length: 3 }, (_, index) => (
            <li key={index} className="flex h-8 items-center gap-2 px-1">
              <Skeleton className="size-4" />
              <Skeleton className="h-4 flex-1" />
            </li>
          ))}
        </ul>
      ) : (
        <>
          <ul className="grid grid-cols-[minmax(0,1fr)] gap-0.5">
            {calendars.map((calendar) => (
              <CalendarRow
                key={calendar.id}
                calendar={calendar}
                visible={!hidden.has(calendar.id)}
                onVisibleChange={onVisibleChange}
                onEdit={onEdit}
                onImport={onImport}
              />
            ))}
          </ul>

          <label htmlFor="calendar-show-tasks" className="flex items-center gap-2 text-sm">
            <Checkbox
              id="calendar-show-tasks"
              checked={showTasks}
              onCheckedChange={(checked) => onShowTasksChange(checked === true)}
            />
            <span>
              <Trans>Show task due dates</Trans>
            </span>
          </label>

          <IcsFeedPanel />
        </>
      )}
    </section>
  )
}

function CalendarRow({
  calendar,
  visible,
  onVisibleChange,
  onEdit,
  onImport,
}: {
  readonly calendar: CalendarSummary
  readonly visible: boolean
  readonly onVisibleChange: (calendarId: string, visible: boolean) => void
  readonly onEdit: (calendar: CalendarSummary) => void
  readonly onImport: (calendar: CalendarSummary) => void
}) {
  const { t } = useLingui()
  const mutations = useCalendarMutations()
  const projects = useQuery(projectsQuery)
  const projectKey =
    calendar.projectId === null
      ? undefined
      : projects.data?.find((project) => project.id === calendar.projectId)?.key
  // Project calendars often share a name: the key tells their controls apart.
  const subject = projectKey === undefined ? calendar.name : t`${calendar.name} (${projectKey})`

  const target: EntityTarget = {
    kind: "calendar",
    calendar,
    onEdit: () => onEdit(calendar),
    onImport: () => onImport(calendar),
  }
  return (
    // Each row stays inside the list, so the key and the menu never slide past its edge.
    <li className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1">
      <EntityContextMenu target={target}>
        <div className="flex min-h-8 min-w-0 items-center gap-2.5 max-md:min-h-11">
          <Checkbox
            aria-label={t`Show ${subject}`}
            checked={visible}
            onCheckedChange={(checked) => onVisibleChange(calendar.id, checked === true)}
          />
          <input
            type="color"
            aria-label={t`Colour of ${subject}`}
            className="size-5 shrink-0 cursor-pointer appearance-none rounded-full border-0 bg-transparent p-0 outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 max-md:size-7 [&::-moz-color-swatch]:rounded-full [&::-moz-color-swatch]:border-0 [&::-webkit-color-swatch]:rounded-full [&::-webkit-color-swatch]:border-0 [&::-webkit-color-swatch-wrapper]:p-0"
            value={calendar.color}
            onChange={(event) => mutations.recolour(calendar, event.currentTarget.value)}
          />
          <span className="min-w-0 flex-1 truncate text-base">{calendar.name}</span>
          {projectKey !== undefined && (
            <span className="shrink-0 font-mono text-xs text-fg-muted">{projectKey}</span>
          )}
          <EntityActionsButton target={target} label={t`Actions for ${subject}`} />
        </div>
      </EntityContextMenu>
      {mutations.error !== null && <ErrorMessage error={mutations.error} />}
    </li>
  )
}

/** Generates, regenerates or turns off the personal read-only ICS subscription URL. */
function IcsFeedPanel() {
  const { t } = useLingui()
  const [url, setUrl] = useState<string | null>(null)
  const feed = useCalendarMutations()

  const copy = async () => {
    if (url === null) return
    try {
      await navigator.clipboard.writeText(url)
      toast.success(t`Feed link copied`)
    } catch {
      toast.error(t`Could not copy the link`)
    }
  }

  return (
    <div className="grid gap-2 border-t pt-4">
      <h3 className="text-sm font-semibold">
        <Trans>Subscribe in another app</Trans>
      </h3>
      <p className="text-xs text-fg-muted">
        <Trans>
          Anyone with this link can read your calendars. Regenerate it or turn it off to revoke
          access.
        </Trans>
      </p>
      {url !== null && (
        <div className="flex gap-2">
          <Input readOnly aria-label={t`Feed link`} value={url} className="text-xs" />
          <Button size="sm" variant="outline" onClick={copy}>
            <Trans>Copy</Trans>
          </Button>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={feed.pending}
          onClick={() => feed.regenerateFeed(setUrl)}
        >
          {url === null ? <Trans>Generate link</Trans> : <Trans>Regenerate link</Trans>}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={feed.pending}
          onClick={() => feed.disableFeed(() => setUrl(null))}
        >
          <Trans>Turn off</Trans>
        </Button>
      </div>
      {feed.error !== null && <ErrorMessage error={feed.error} />}
    </div>
  )
}
