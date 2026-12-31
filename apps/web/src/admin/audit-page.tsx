import type { TrailEvent, TrailFilter } from "@audit/domain/trail/schema"
import type { ProjectId, UserId } from "@audit/domain/ids"
import { Button } from "@audit/kit/button"
import { DateField } from "@audit/kit/date"
import { Combobox, Select } from "@audit/kit/select"
import { DataTable } from "@audit/kit/table"
import { adminComponentsQuery, holds, saveBlob, trailCsv, trailQuery } from "@audit/web-core/admin"
import { callApi } from "@audit/web-core/api"
import { enabledComponentsQuery } from "@audit/web-core/extensions/enabled"
import { i18n } from "@audit/web-core/i18n"
import { formatDateTime, formatDay } from "@audit/web-core/time"
import { membersQuery, projectsQuery, sessionQuery } from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { keepPreviousData, useQuery } from "@tanstack/solid-query"
import Download from "lucide-solid/icons/download"
import ShieldCheck from "lucide-solid/icons/shield-check"
import { createMemo, createSignal, Show } from "solid-js"
import { Allowed, SettingsScreen, usePending } from "../settings/frame.tsx"
import { toast } from "@audit/web-core/toast"
import { actionOptions, actionWords, entityWords } from "./trail-words.ts"

const actorName = (event: TrailEvent) =>
  event.actorName ??
  (event.actorType === "system"
    ? t`System`
    : event.actorType === "component"
      ? (event.meta.component ?? t`Component`)
      : "—")

/** The audit log: every recorded change, filtered, paged back, exported, and its chain verified. */
export const AdminAuditPage = () => {
  const session = useQuery(() => sessionQuery)
  const members = useQuery(() => membersQuery)
  const projects = useQuery(() => projectsQuery)
  const enabled = useQuery(() => enabledComponentsQuery)
  // Installed but turned off, a component is named only in the owner's list.
  const installed = useQuery(() => ({
    ...adminComponentsQuery,
    enabled: holds(session.data ?? undefined, "components.manage"),
  }))
  const [actor, setActor] = createSignal<string>()
  const [action, setAction] = createSignal("")
  const [actionText, setActionText] = createSignal("")
  const [project, setProject] = createSignal("any")
  const [from, setFrom] = createSignal("")
  const [to, setTo] = createSignal("")
  const [before, setBefore] = createSignal<ReadonlyArray<number>>([])
  const [verified, setVerified] = createSignal<string>()
  const [verifying, verify] = usePending()
  const people = createMemo(
    () =>
      new Map((members.data ?? []).map((member) => [member.userId as string, member.displayName])),
  )
  const projectNames = createMemo(
    () =>
      new Map(
        (projects.data ?? []).flatMap((entry) =>
          entry.name === null ? [] : [[entry.id as string, entry.name] as const],
        ),
      ),
  )
  const componentNames = createMemo(
    () =>
      new Map([
        ...(installed.data?.installed ?? []).map(
          (entry) => [entry.id as string, entry.name] as const,
        ),
        ...(enabled.data ?? []).map((entry) => [entry.id as string, entry.name] as const),
      ]),
  )
  const entityOf = (event: TrailEvent) =>
    entityWords(event, {
      person: (id) => people().get(id),
      project: (id) => projectNames().get(id),
      component: (id) => componentNames().get(id),
    })

  const filter = createMemo((): TrailFilter => {
    const cursor = before().at(-1)
    return {
      limit: 50,
      ...(actor() === undefined ? {} : { actorId: actor() as UserId }),
      ...(action() === "" ? {} : { action: action() }),
      ...(project() === "any" ? {} : { projectId: project() as ProjectId }),
      ...(from() === "" ? {} : { from: new Date(`${from()}T00:00:00`) }),
      ...(to() === "" ? {} : { to: new Date(`${to()}T23:59:59`) }),
      ...(cursor === undefined ? {} : { before: cursor }),
    }
  })
  const page = useQuery(() => ({
    ...trailQuery(filter()),
    placeholderData: keepPreviousData,
  }))
  // The actions named here and those on the page, in the table's words; an id typed as it is too.
  const actions = createMemo(() =>
    actionOptions(
      actionText(),
      (page.data?.events ?? []).map((event) => event.action),
    ),
  )
  const narrow = (apply: () => void) => {
    apply()
    setBefore([])
  }

  const exportCsv = () => {
    const events = page.data?.events ?? []
    saveBlob(new Blob([trailCsv(events)], { type: "text/csv" }), "audit-log.csv")
  }

  const check = () =>
    verify(async () => {
      try {
        const result = await callApi((api) => api.trail.verify())
        setVerified(
          result.ok
            ? t`No changes found in ${i18n.number(result.checked ?? 0)} entries`
            : t`Entry ${result.firstBrokenPos ?? "?"} was changed after it was written`,
        )
      } catch {
        toast({ title: t`Could not verify the trail. Try again.`, tone: "error" })
      }
    })

  return (
    <Allowed when={holds(session.data ?? undefined, "trail.read")} title={t`Audit log`}>
      <SettingsScreen
        title={t`Audit log`}
        description={t`Every change made in the workspace, by whom and when.`}
        actions={
          <>
            <Button icon={ShieldCheck} collapse loading={verifying()} onClick={() => void check()}>
              {t`Verify integrity`}
            </Button>
            <Button icon={Download} collapse onClick={exportCsv}>
              {t`Export CSV`}
            </Button>
          </>
        }
      >
        <Show when={verified()}>
          <p class="text-base text-fg" role="status">
            {verified()}
          </p>
        </Show>
        <section class="flex flex-wrap items-end gap-3" aria-label={t`Filters`}>
          <Combobox
            label={t`Who`}
            class="w-full sm:w-48"
            placeholder={t`Anyone`}
            value={actor()}
            options={(members.data ?? []).map((member) => ({
              value: member.userId,
              label: member.displayName,
            }))}
            onChange={(value) => narrow(() => setActor(value))}
          />
          <Combobox
            label={t`Action`}
            class="w-full sm:w-48"
            placeholder={t`Any action`}
            value={action() === "" ? undefined : action()}
            options={actions()}
            onChange={(value) => narrow(() => setAction(value ?? ""))}
            onInputChange={(text) => {
              setActionText(text)
              // An emptied field is no filter; the list keeps a chosen option until told.
              if (text === "" && action() !== "") narrow(() => setAction(""))
            }}
          />
          <Select
            label={t`Project`}
            class="w-full sm:w-40"
            value={project()}
            options={[
              { value: "any", label: t`Any project` },
              ...(projects.data ?? [])
                .filter((entry) => !entry.metadataOnly && entry.name !== null)
                .map((entry) => ({ value: entry.id, label: entry.name! })),
            ]}
            onChange={(value) => narrow(() => setProject(value))}
          />
          <DateField
            label={t`From`}
            class="w-full sm:w-36"
            value={from()}
            onChange={(value) => narrow(() => setFrom(value))}
            placeholder={t`Any day`}
            display={(day) => formatDay(day, { dateStyle: "medium" })}
            locale={i18n.locale}
          />
          <DateField
            label={t`To`}
            class="w-full sm:w-36"
            value={to()}
            onChange={(value) => narrow(() => setTo(value))}
            placeholder={t`Any day`}
            display={(day) => formatDay(day, { dateStyle: "medium" })}
            locale={i18n.locale}
          />
        </section>
        <DataTable
          label={t`Audit log`}
          rows={page.isPending ? undefined : (page.data?.events ?? [])}
          rowId={(event) => event.id}
          rowLabel={(event) => actionWords(event.action)}
          phone="stack"
          empty={
            <p class="px-4 py-3 text-sm text-fg-subtle">{t`Nothing recorded matches these filters.`}</p>
          }
          columns={[
            {
              id: "action",
              header: t`Action`,
              width: "w-48",
              cell: (event) => <span title={event.action}>{actionWords(event.action)}</span>,
            },
            {
              id: "actor",
              header: t`Who`,
              width: "w-52",
              phone: "labelled",
              cell: (event) => (
                <span class="block truncate" dir="auto">
                  {actorName(event)}
                </span>
              ),
            },
            {
              id: "entity",
              header: t`Entity`,
              phone: "labelled",
              // The column takes what the others leave. In the table a name adds nothing to its
              // width (`contain`): a long one stops at the edge, whole in the title, and When stays.
              width: "min-w-24",
              cell: (event) => (
                <span
                  class="block truncate text-fg-subtle in-[td]:[contain:inline-size] max-md:whitespace-normal"
                  dir="auto"
                  title={entityOf(event)}
                >
                  {entityOf(event) ?? "—"}
                </span>
              ),
            },
            {
              id: "at",
              header: t`When`,
              width: "w-44 min-w-44",
              phone: "labelled",
              cell: (event) => <span class="whitespace-nowrap">{formatDateTime(event.at)}</span>,
            },
          ]}
        />
        <div class="flex items-center justify-end gap-2">
          <Button
            disabled={before().length === 0}
            onClick={() => setBefore((list) => list.slice(0, -1))}
          >
            {t`Newer`}
          </Button>
          <Button
            disabled={page.data?.nextBefore == null}
            onClick={() => {
              const next = page.data?.nextBefore
              if (next != null) setBefore((list) => [...list, next])
            }}
          >
            {t`Older`}
          </Button>
        </div>
      </SettingsScreen>
    </Allowed>
  )
}
