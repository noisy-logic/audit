import { t as tMacro } from "@lingui/core/macro"
import { Plural, Trans, useLingui } from "@lingui/react/macro"
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query"
import { createFileRoute } from "@tanstack/react-router"
import { Schema } from "effect"
import { Fragment, useId, useState, type FormEvent } from "react"
import type { EntityId, ProjectId, UserId } from "@audit/domain/ids"
import type { TrailEvent, TrailFilter } from "@audit/domain/trail/schema"
import { Badge } from "@audit/ui/badge.tsx"
import { Button } from "@audit/ui/button.tsx"
import { DateField } from "@audit/ui/date-field.tsx"
import { Input } from "@audit/ui/input.tsx"
import { Label } from "@audit/ui/label.tsx"
import {
  Table,
  TableBody,
  TableCard,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@audit/ui/table.tsx"
import {
  Bot,
  ChevronRight,
  Cog,
  Download,
  ScrollText,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react"
import { EmptyState, ErrorMessage, PageHeader } from "../components/feedback.tsx"
import { FilterBar, FilterOptions } from "../components/filter-bar.tsx"
import { EntityChip } from "../components/mentions/entity-chip.tsx"
import { applySearchPatch, TableSkeleton, type SearchPatch } from "../components/settings/parts.tsx"
import { formatDateTime } from "@audit/web-core/format"
import { callApi } from "@audit/web-core/api"
import { relativeTime } from "@audit/web-core/inbox"
import { adminProjectsQuery, membersQuery } from "@audit/web-core/queries"
import { DAY_PATTERN } from "@audit/web-core/forms"

/** Every filter the trail API takes, in the URL so a filtered log can be shared. Dates are days. */
const AuditSearch = Schema.Struct({
  actor: Schema.optionalKey(Schema.String),
  action: Schema.optionalKey(Schema.String),
  entity: Schema.optionalKey(Schema.String),
  project: Schema.optionalKey(Schema.String),
  from: Schema.optionalKey(Schema.String),
  to: Schema.optionalKey(Schema.String),
})
type AuditSearch = typeof AuditSearch.Type

export const Route = createFileRoute("/_app/admin/audit")({
  validateSearch: Schema.toStandardSchemaV1(AuditSearch),
  staticData: { crumb: () => ({ label: tMacro`Audit log` }) },
  component: AuditPage,
})

const PAGE_SIZE = 50
const EXPORT_PAGE_SIZE = 200

/** The API filter for the URL's filters; a day range covers both whole days in local time. */
const toFilter = (search: AuditSearch): Omit<TrailFilter, "limit" | "before"> => ({
  ...(search.actor === undefined ? {} : { actorId: search.actor as UserId }),
  ...(search.action === undefined ? {} : { action: search.action }),
  ...(search.entity === undefined ? {} : { entityId: search.entity as EntityId }),
  ...(search.project === undefined ? {} : { projectId: search.project as ProjectId }),
  ...(search.from === undefined || !DAY_PATTERN.test(search.from)
    ? {}
    : { from: new Date(`${search.from}T00:00:00`) }),
  ...(search.to === undefined || !DAY_PATTERN.test(search.to)
    ? {}
    : { to: new Date(`${search.to}T23:59:59.999`) }),
})

function AuditPage() {
  const { t } = useLingui()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const members = useQuery(membersQuery)
  const projects = useQuery(adminProjectsQuery)
  const filter = toFilter(search)

  const patch = (next: SearchPatch<AuditSearch>) =>
    void navigate({ search: (previous) => applySearchPatch(previous, next), replace: true })
  const clear = () =>
    patch({
      actor: undefined,
      action: undefined,
      entity: undefined,
      project: undefined,
      from: undefined,
      to: undefined,
    })

  const trail = useInfiniteQuery({
    queryKey: ["trail", filter],
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam }) =>
      callApi((api) =>
        api.trail.list({
          query: {
            ...filter,
            limit: PAGE_SIZE,
            ...(pageParam === undefined ? {} : { before: pageParam }),
          },
        }),
      ),
    getNextPageParam: (page) => page.nextBefore ?? undefined,
  })

  const verify = useMutation({
    mutationFn: () => callApi((api) => api.trail.verify()),
  })

  // Pages through every matching event and saves them as JSON Lines, newest first.
  const exportLog = useMutation({
    mutationFn: async () => {
      const lines: string[] = []
      let before: number | undefined
      do {
        const page = await callApi((api) =>
          api.trail.list({
            query: {
              ...filter,
              limit: EXPORT_PAGE_SIZE,
              ...(before === undefined ? {} : { before }),
            },
          }),
        )
        for (const event of page.events) lines.push(JSON.stringify(event))
        before = page.nextBefore ?? undefined
      } while (before !== undefined)
      const url = URL.createObjectURL(
        new Blob([lines.join("\n")], { type: "application/x-ndjson" }),
      )
      const link = document.createElement("a")
      link.href = url
      link.download = `audit-log-${new Date().toISOString().slice(0, 10)}.jsonl`
      document.body.append(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
    },
  })

  const events: ReadonlyArray<TrailEvent> = trail.data?.pages.flatMap((page) => page.events) ?? []
  const memberName = (id: string) =>
    members.data?.find((member) => member.userId === id)?.displayName ?? id
  const projectName = (id: string) => {
    const project = projects.data?.find((candidate) => candidate.id === id)
    return project === undefined ? id : `${project.key} · ${project.name}`
  }
  const filtered = Object.keys(filter).length > 0

  return (
    <>
      <PageHeader
        title={t`Audit log`}
        description={t`A tamper-evident record of changes in this workspace.`}
        actions={
          <>
            <Button
              variant="outline"
              onClick={() => exportLog.mutate()}
              disabled={exportLog.isPending}
            >
              <Download aria-hidden="true" />
              {exportLog.isPending ? t`Exporting…` : t`Export`}
            </Button>
            <Button variant="outline" onClick={() => verify.mutate()} disabled={verify.isPending}>
              <ShieldCheck aria-hidden="true" />
              {verify.isPending ? t`Verifying…` : t`Verify integrity`}
            </Button>
          </>
        }
      />
      <div className="space-y-4">
        {exportLog.error !== null && <ErrorMessage error={exportLog.error} />}
        {verify.error !== null && <ErrorMessage error={verify.error} />}
        {verify.data !== undefined && (
          <output
            className={`flex items-start gap-3 rounded-lg border p-4 ${verify.data.ok ? "border-success/30 bg-success/5" : "border-danger/40 bg-danger/5"}`}
          >
            {verify.data.ok ? (
              <ShieldCheck aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-success" />
            ) : (
              <ShieldAlert aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-danger" />
            )}
            <div>
              <p className="font-medium text-fg-strong">
                {verify.data.ok ? <Trans>Chain intact</Trans> : <Trans>Chain broken</Trans>}
              </p>
              <p className="text-fg-muted">
                {verify.data.ok ? (
                  verify.data.checked !== null && (
                    <Plural
                      value={verify.data.checked}
                      one="# event checked."
                      other="# events checked."
                    />
                  )
                ) : (
                  <Trans>Broken at sequence {verify.data.firstBrokenPos ?? "?"}.</Trans>
                )}
              </p>
            </div>
          </output>
        )}

        <FilterBar
          label={t`Audit log filters`}
          filters={[
            {
              id: "actor",
              label: t`Actor`,
              value: search.actor === undefined ? undefined : memberName(search.actor),
              onClear: () => patch({ actor: undefined }),
              editor: (close) => (
                <FilterOptions
                  label={t`Actor`}
                  options={(members.data ?? []).map((member) => ({
                    value: member.userId,
                    label: member.displayName,
                  }))}
                  value={search.actor}
                  onPick={(value) => {
                    patch({ actor: value })
                    close()
                  }}
                />
              ),
            },
            {
              id: "action",
              label: t`Action`,
              value: search.action,
              onClear: () => patch({ action: undefined }),
              editor: (close) => (
                <TextFilter
                  label={t`Action starts with`}
                  placeholder={t`for example member.role`}
                  value={search.action ?? ""}
                  onApply={(value) => {
                    patch({ action: value === "" ? undefined : value })
                    close()
                  }}
                />
              ),
            },
            {
              id: "project",
              label: t`Project`,
              value: search.project === undefined ? undefined : projectName(search.project),
              onClear: () => patch({ project: undefined }),
              editor: (close) => (
                <FilterOptions
                  label={t`Project`}
                  options={(projects.data ?? []).map((project) => ({
                    value: project.id,
                    label: `${project.key} · ${project.name}`,
                  }))}
                  value={search.project}
                  onPick={(value) => {
                    patch({ project: value })
                    close()
                  }}
                />
              ),
            },
            {
              id: "entity",
              label: t`Target`,
              value: search.entity,
              onClear: () => patch({ entity: undefined }),
              editor: (close) => (
                <TextFilter
                  label={t`Target ID`}
                  placeholder={t`The ID of a task, doc, member…`}
                  value={search.entity ?? ""}
                  onApply={(value) => {
                    patch({ entity: value === "" ? undefined : value })
                    close()
                  }}
                />
              ),
            },
            {
              id: "date",
              label: t`Date`,
              value:
                search.from === undefined && search.to === undefined
                  ? undefined
                  : `${search.from ?? "…"} – ${search.to ?? "…"}`,
              onClear: () => patch({ from: undefined, to: undefined }),
              editor: (close) => (
                <DateFilter
                  from={search.from ?? ""}
                  to={search.to ?? ""}
                  onApply={(from, to) => {
                    patch({ from: from === "" ? undefined : from, to: to === "" ? undefined : to })
                    close()
                  }}
                />
              ),
            },
          ]}
          onClear={clear}
        />

        {trail.isError ? (
          <ErrorMessage error={trail.error} onRetry={() => void trail.refetch()} />
        ) : trail.data !== undefined && events.length === 0 ? (
          <EmptyState
            icon={ScrollText}
            title={filtered ? t`No events match these filters` : t`No events recorded yet`}
            description={
              filtered
                ? t`Try a wider date range or remove a filter.`
                : t`Changes people make in the workspace are recorded here as they happen.`
            }
            action={
              filtered ? (
                <Button variant="outline" onClick={clear}>
                  <Trans>Clear filters</Trans>
                </Button>
              ) : undefined
            }
          />
        ) : (
          <TableCard
            footer={
              trail.data === undefined ? undefined : (
                <>
                  <span>
                    <Plural value={events.length} one="# event shown" other="# events shown" />
                  </span>
                  {trail.hasNextPage && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={trail.isFetchingNextPage}
                      onClick={() => void trail.fetchNextPage()}
                    >
                      {trail.isFetchingNextPage ? t`Loading…` : t`Load more`}
                    </Button>
                  )}
                </>
              )
            }
          >
            {trail.isPending ? (
              <TableSkeleton rows={8} label={t`Loading the audit log`} />
            ) : (
              <Table stacked aria-label={t`Audit events`}>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-0">
                      <span className="sr-only">
                        <Trans>Details</Trans>
                      </span>
                    </TableHead>
                    <TableHead>
                      <Trans>When</Trans>
                    </TableHead>
                    <TableHead>
                      <Trans>Actor</Trans>
                    </TableHead>
                    <TableHead>
                      <Trans>Action</Trans>
                    </TableHead>
                    <TableHead>
                      <Trans>Target</Trans>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {events.map((event) => (
                    <EventRow key={event.id} event={event} projectName={projectName} />
                  ))}
                </TableBody>
              </Table>
            )}
          </TableCard>
        )}
      </div>
    </>
  )
}

/** A filter that takes typed text, applied with Enter or the button. */
function TextFilter({
  label,
  placeholder,
  value,
  onApply,
}: {
  readonly label: string
  readonly placeholder: string
  readonly value: string
  readonly onApply: (value: string) => void
}) {
  const { t } = useLingui()
  const id = useId()
  const [draft, setDraft] = useState(value)
  return (
    <form
      className="space-y-2 p-3"
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        onApply(draft.trim())
      }}
    >
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        value={draft}
        placeholder={placeholder}
        className="font-mono text-sm"
        onChange={(event) => setDraft(event.currentTarget.value)}
      />
      <Button type="submit" size="sm" className="w-full">
        {t`Apply`}
      </Button>
    </form>
  )
}

function DateFilter({
  from,
  to,
  onApply,
}: {
  readonly from: string
  readonly to: string
  readonly onApply: (from: string, to: string) => void
}) {
  const { t } = useLingui()
  const id = useId()
  const [start, setStart] = useState(from)
  const [end, setEnd] = useState(to)
  return (
    <form
      className="space-y-3 p-3"
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        onApply(start, end)
      }}
    >
      <div className="space-y-2">
        <Label htmlFor={`${id}-from`}>{t`From`}</Label>
        <DateField
          id={`${id}-from`}
          clearable
          className="w-full"
          value={start}
          max={end}
          onValueChange={setStart}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${id}-to`}>{t`To`}</Label>
        <DateField
          id={`${id}-to`}
          clearable
          className="w-full"
          value={end}
          min={start}
          onValueChange={setEnd}
        />
      </div>
      <Button type="submit" size="sm" className="w-full">
        {t`Apply`}
      </Button>
    </form>
  )
}

function ActorCell({ event }: { readonly event: TrailEvent }) {
  const { t } = useLingui()
  if (event.actorType === "system") {
    return (
      <span className="inline-flex items-center gap-1.5 text-fg-muted">
        <Cog aria-hidden="true" className="size-3.5" />
        {t`System`}
      </span>
    )
  }
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      {event.actorType === "ai" && <Bot aria-hidden="true" className="size-3.5 text-fg-muted" />}
      <span className="truncate">{event.actorName ?? t`Unknown`}</span>
      {event.actorType === "ai" && <Badge variant="outline">{t`AI`}</Badge>}
    </span>
  )
}

const show = (value: unknown) =>
  value === null || value === undefined
    ? "—"
    : typeof value === "string"
      ? value
      : JSON.stringify(value)

function EventRow({
  event,
  projectName,
}: {
  readonly event: TrailEvent
  readonly projectName: (id: string) => string
}) {
  const { t } = useLingui()
  const [open, setOpen] = useState(false)
  const detailsId = useId()
  const meta = event.meta
  return (
    <Fragment>
      <TableRow aria-selected={open}>
        <TableCell data-slot="table-actions" className="w-0 pe-0">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-expanded={open}
            aria-controls={detailsId}
            aria-label={t`Details of ${event.action}`}
            onClick={() => setOpen(!open)}
          >
            <ChevronRight
              aria-hidden="true"
              className={`transition-transform motion-reduce:transition-none ${open ? "rotate-90" : ""}`}
            />
          </Button>
        </TableCell>
        <TableCell label={t`When`} className="text-fg-muted" title={formatDateTime(event.at)}>
          <time dateTime={event.at.toISOString()}>{relativeTime(event.at)}</time>
        </TableCell>
        <TableCell label={t`Actor`} className="max-w-56">
          <ActorCell event={event} />
        </TableCell>
        <TableCell label={t`Action`}>
          <code className="font-mono text-sm text-fg-strong">{event.action}</code>
        </TableCell>
        <TableCell label={t`Target`} showLabel className="max-w-72">
          {event.entityType === null && event.entityId === null ? (
            <span className="text-fg-muted">—</span>
          ) : (
            <span className="flex min-w-0 items-baseline gap-2">
              {event.entityType !== null && <span>{event.entityType}</span>}
              {event.entityId !== null && (
                <span className="truncate font-mono text-xs text-fg-muted" title={event.entityId}>
                  {event.entityId}
                </span>
              )}
            </span>
          )}
        </TableCell>
      </TableRow>
      {open && (
        <TableRow id={detailsId} className="bg-elevated hover:bg-elevated">
          <TableCell colSpan={5} className="whitespace-normal">
            <div className="grid gap-4 py-2 md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
                <dt className="text-fg-muted">{t`Sequence`}</dt>
                <dd className="font-mono">{event.seq}</dd>
                <dt className="text-fg-muted">{t`Time`}</dt>
                <dd>{formatDateTime(event.at)}</dd>
                {event.entityId !== null && (
                  <>
                    <dt className="text-fg-muted">{t`Target`}</dt>
                    <dd className="min-w-0 space-y-1">
                      <EntityChip
                        id={event.entityId}
                        type={event.entityType ?? ""}
                        label={event.entityType ?? event.entityId}
                      />
                      <span className="block font-mono text-xs break-all text-fg-muted">
                        {event.entityId}
                      </span>
                    </dd>
                  </>
                )}
                {event.projectId !== null && (
                  <>
                    <dt className="text-fg-muted">{t`Project`}</dt>
                    <dd>{projectName(event.projectId)}</dd>
                  </>
                )}
                {event.onBehalfOf !== null && (
                  <>
                    <dt className="text-fg-muted">{t`On behalf of`}</dt>
                    <dd className="font-mono break-all">{event.onBehalfOf}</dd>
                  </>
                )}
                {meta.ip !== undefined && (
                  <>
                    <dt className="text-fg-muted">{t`IP address`}</dt>
                    <dd className="font-mono">{meta.ip}</dd>
                  </>
                )}
                {meta.userAgent !== undefined && (
                  <>
                    <dt className="text-fg-muted">{t`Device`}</dt>
                    <dd className="break-words">{meta.userAgent}</dd>
                  </>
                )}
                {meta.requestId !== undefined && (
                  <>
                    <dt className="text-fg-muted">{t`Request`}</dt>
                    <dd className="font-mono break-all">{meta.requestId}</dd>
                  </>
                )}
              </dl>
              <div className="min-w-0 space-y-3">
                {event.diff !== null && Object.keys(event.diff).length > 0 && (
                  <table className="w-full text-sm">
                    <caption className="pb-1 text-start font-medium text-fg-strong">
                      {t`Changes`}
                    </caption>
                    <thead>
                      <tr className="text-xs text-fg-muted">
                        <th className="py-1 pe-3 text-start font-medium">{t`Field`}</th>
                        <th className="py-1 pe-3 text-start font-medium">{t`Before`}</th>
                        <th className="py-1 text-start font-medium">{t`After`}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {Object.entries(event.diff).map(([field, [before, after]]) => (
                        <tr key={field} className="border-t border-hairline align-top">
                          <td className="py-1 pe-3 font-mono">{field}</td>
                          <td className="py-1 pe-3 break-all text-fg-muted line-through decoration-fg-muted/50">
                            {show(before)}
                          </td>
                          <td className="py-1 break-all">{show(after)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {meta.details !== undefined && (
                  <div>
                    <p className="pb-1 text-sm font-medium text-fg-strong">{t`Details`}</p>
                    <pre className="max-h-64 overflow-auto rounded-md bg-recessed p-2 font-mono text-xs">
                      {JSON.stringify(meta.details, null, 2)}
                    </pre>
                  </div>
                )}
                {event.diff === null && meta.details === undefined && (
                  <p className="text-sm text-fg-muted">{t`No field changes recorded.`}</p>
                )}
              </div>
            </div>
          </TableCell>
        </TableRow>
      )}
    </Fragment>
  )
}
