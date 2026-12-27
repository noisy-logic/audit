import type { TrailEvent, TrailFilter } from "@audit/domain/trail/schema"
import type { ProjectId, UserId } from "@audit/domain/ids"
import { Badge } from "@audit/kit/badge"
import { Button } from "@audit/kit/button"
import { Input } from "@audit/kit/field"
import { Combobox, Select } from "@audit/kit/select"
import { SettingsRow, SettingsSection } from "@audit/kit/settings"
import { DataTable } from "@audit/kit/table"
import { entityActions } from "@audit/web-core/actions/entity"
import { holds, saveBlob, trailCsv, trailQuery } from "@audit/web-core/admin"
import { callApi } from "@audit/web-core/api"
import { formatDateTime } from "@audit/web-core/format"
import {
  adminProjectsQuery,
  keys,
  membersQuery,
  projectsQuery,
  sessionQuery,
} from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import { useNavigate } from "@tanstack/solid-router"
import Download from "lucide-solid/icons/download"
import Lock from "lucide-solid/icons/lock"
import ShieldCheck from "lucide-solid/icons/shield-check"
import { createMemo, createSignal, Show } from "solid-js"
import { actionEntries } from "../actions/entity-menu.tsx"
import { Allowed, SettingsScreen, usePending } from "../settings/frame.tsx"
import { toast } from "@audit/web-core/toast"

/** Every project of the workspace, restricted ones included by name only, with their actions. */
export const AdminProjectsPage = () => {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const session = useQuery(() => sessionQuery)
  const projects = useQuery(() => adminProjectsQuery)

  return (
    <Allowed when={holds(session.data ?? undefined, "workspace.settings")} title={t`Projects`}>
      <SettingsScreen
        title={t`Projects`}
        description={t`All projects of the workspace. Restricted ones you are not in show only that they exist.`}
        wide
      >
        <SettingsSection
          title={t`All projects`}
          description={t`Archive, restore or delete from a row's menu.`}
        >
          <DataTable
            label={t`Projects`}
            rows={projects.isPending ? undefined : (projects.data ?? [])}
            rowId={(project) => project.id}
            rowLabel={(project) => project.name ?? t`Restricted project`}
            phone="stack"
            columns={[
              {
                id: "name",
                header: t`Name`,
                cell: (project) =>
                  project.metadataOnly || project.name === null ? (
                    <span class="flex items-center gap-2 text-fg-subtle">
                      <Lock size={14} aria-hidden="true" />
                      {t`Restricted project`}
                    </span>
                  ) : (
                    <a
                      href={`/p/${project.slug!}/settings`}
                      class="truncate rounded-sm font-medium text-fg-strong underline-offset-2 hover:underline"
                      dir="auto"
                    >
                      {project.name}
                    </a>
                  ),
              },
              {
                id: "visibility",
                header: t`Visibility`,
                width: "w-40",
                phone: "labelled",
                cell: (project) =>
                  project.visibility === "restricted" ? t`Only people added` : t`Everyone`,
              },
              {
                id: "status",
                header: t`Status`,
                width: "w-28",
                phone: "labelled",
                cell: (project) => (
                  <Badge tone={project.status === "active" ? "success" : "neutral"}>
                    {project.status === "active" ? t`Active` : t`Archived`}
                  </Badge>
                ),
              },
            ]}
            rowMenu={(project) =>
              project.metadataOnly
                ? []
                : actionEntries(
                    entityActions(
                      { queryClient, navigate: (href) => void navigate({ href }) },
                      { kind: "project", project },
                      { me: session.data ?? undefined },
                    ),
                    (action) => action.href === undefined && action.run !== undefined,
                  )
            }
          />
        </SettingsSection>
      </SettingsScreen>
    </Allowed>
  )
}

const sourceName = (source: string) =>
  source === "direct"
    ? t`Direct`
    : source === "team"
      ? t`Through a team`
      : source === "role"
        ? t`Through a role`
        : t`Inherited`

/** Access review: what one person can reach, or who can reach one project, and why. */
export const AdminAccessPage = () => {
  const session = useQuery(() => sessionQuery)
  const members = useQuery(() => membersQuery)
  const projects = useQuery(() => projectsQuery)
  const [person, setPerson] = createSignal<string>()
  const [project, setProject] = createSignal<string>()
  const personReview = useQuery(() => ({
    queryKey: keys.adminAccessPerson(person() ?? ""),
    queryFn: () =>
      callApi((api) => api.admin.accessPerson({ params: { userId: person()! as UserId } })),
    enabled: person() !== undefined,
  }))
  const itemReview = useQuery(() => ({
    queryKey: keys.adminAccessItem(project() ?? ""),
    queryFn: () =>
      callApi((api) => api.admin.accessItem({ params: { entityId: project()! as never } })),
    enabled: project() !== undefined,
  }))
  const nameOf = (userId: string | null) =>
    members.data?.find((member) => member.userId === userId)?.displayName ?? "—"

  return (
    <Allowed when={holds(session.data ?? undefined, "members.manage")} title={t`Access review`}>
      <SettingsScreen
        title={t`Access review`}
        description={t`Who can reach what, and through which grant.`}
        wide
      >
        <SettingsSection title={t`By person`} description={t`Everything one person can reach.`}>
          <SettingsRow label={t`Person`}>
            <Combobox
              label={t`Person`}
              hideLabel
              class="sm:w-72"
              value={person()}
              options={(members.data ?? []).map((member) => ({
                value: member.userId,
                label: member.displayName,
                description: member.email,
              }))}
              onChange={setPerson}
            />
          </SettingsRow>
          <Show when={person() !== undefined}>
            <DataTable
              label={t`Grants of this person`}
              rows={personReview.isPending ? undefined : (personReview.data?.grants ?? [])}
              rowId={(grant) => `${grant.entityId}:${grant.source}:${grant.principalId ?? ""}`}
              rowLabel={(grant) => grant.entityTitle}
              phone="stack"
              empty={
                <p class="px-4 py-3 text-sm text-fg-subtle">{t`No grants beyond the workspace role.`}</p>
              }
              columns={[
                {
                  id: "item",
                  header: t`Item`,
                  cell: (grant) => (
                    <span class="flex items-center gap-2" dir="auto">
                      {grant.entityTitle}
                      <Show when={grant.restricted}>
                        <Lock
                          size={14}
                          class="text-fg-subtle"
                          role="img"
                          aria-label={t`Restricted`}
                        />
                      </Show>
                    </span>
                  ),
                },
                {
                  id: "role",
                  header: t`Role`,
                  width: "w-28",
                  phone: "labelled",
                  cell: (grant) => grant.role,
                },
                {
                  id: "source",
                  header: t`Through`,
                  width: "w-44",
                  phone: "labelled",
                  cell: (grant) =>
                    grant.teamName === null
                      ? sourceName(grant.source)
                      : `${sourceName(grant.source)}: ${grant.teamName}`,
                },
              ]}
            />
          </Show>
        </SettingsSection>
        <SettingsSection title={t`By project`} description={t`Everyone who can reach one project.`}>
          <SettingsRow label={t`Project`}>
            <Combobox
              label={t`Project`}
              hideLabel
              class="sm:w-72"
              value={project()}
              options={(projects.data ?? [])
                .filter((entry) => !entry.metadataOnly && entry.name !== null)
                .map((entry) => ({ value: entry.id, label: entry.name! }))}
              onChange={setProject}
            />
          </SettingsRow>
          <Show when={project() !== undefined}>
            <DataTable
              label={t`People who can reach this project`}
              rows={itemReview.isPending ? undefined : (itemReview.data?.effective ?? [])}
              rowId={(entry) => entry.userId}
              rowLabel={(entry) => nameOf(entry.userId)}
              columns={[
                { id: "person", header: t`Person`, cell: (entry) => nameOf(entry.userId) },
                {
                  id: "role",
                  header: t`Role`,
                  width: "w-32",
                  phone: "labelled",
                  cell: (entry) => entry.role,
                },
              ]}
            />
          </Show>
        </SettingsSection>
      </SettingsScreen>
    </Allowed>
  )
}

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
  const [actor, setActor] = createSignal<string>()
  const [action, setAction] = createSignal("")
  const [project, setProject] = createSignal("any")
  const [from, setFrom] = createSignal("")
  const [to, setTo] = createSignal("")
  const [before, setBefore] = createSignal<ReadonlyArray<number>>([])
  const [verified, setVerified] = createSignal<string>()
  const [verifying, verify] = usePending()

  const filter = createMemo((): TrailFilter => {
    const cursor = before().at(-1)
    return {
      limit: 50,
      ...(actor() === undefined ? {} : { actorId: actor() as UserId }),
      ...(action().trim() === "" ? {} : { action: action().trim() }),
      ...(project() === "any" ? {} : { projectId: project() as ProjectId }),
      ...(from() === "" ? {} : { from: new Date(`${from()}T00:00:00`) }),
      ...(to() === "" ? {} : { to: new Date(`${to()}T23:59:59`) }),
      ...(cursor === undefined ? {} : { before: cursor }),
    }
  })
  const page = useQuery(() => ({
    ...trailQuery(filter()),
    placeholderData: (previous) => previous,
  }))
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
            ? t`Chain intact (${result.checked ?? 0} checked)`
            : t`Chain broken at sequence ${result.firstBrokenPos ?? "?"}`,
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
        wide
      >
        <Show when={verified()}>
          <p class="text-base text-fg" role="status">
            {verified()}
          </p>
        </Show>
        <section class="flex flex-wrap items-end gap-3" aria-label={t`Filters`}>
          <Combobox
            label={t`Who`}
            class="w-full sm:w-56"
            value={actor()}
            options={(members.data ?? []).map((member) => ({
              value: member.userId,
              label: member.displayName,
            }))}
            onChange={(value) => narrow(() => setActor(value))}
          />
          <label class="flex w-full flex-col gap-1.5 sm:w-48">
            <span class="text-base font-medium text-fg">{t`Action`}</span>
            <Input
              placeholder="project.created"
              value={action()}
              onChange={(event) => narrow(() => setAction(event.currentTarget.value))}
            />
          </label>
          <Select
            label={t`Project`}
            class="w-full sm:w-48"
            value={project()}
            options={[
              { value: "any", label: t`Any project` },
              ...(projects.data ?? [])
                .filter((entry) => !entry.metadataOnly && entry.name !== null)
                .map((entry) => ({ value: entry.id, label: entry.name! })),
            ]}
            onChange={(value) => narrow(() => setProject(value))}
          />
          <label class="flex flex-col gap-1.5">
            <span class="text-base font-medium text-fg">{t`From`}</span>
            <Input
              type="date"
              value={from()}
              onChange={(event) => narrow(() => setFrom(event.currentTarget.value))}
            />
          </label>
          <label class="flex flex-col gap-1.5">
            <span class="text-base font-medium text-fg">{t`To`}</span>
            <Input
              type="date"
              value={to()}
              onChange={(event) => narrow(() => setTo(event.currentTarget.value))}
            />
          </label>
        </section>
        <DataTable
          label={t`Audit log`}
          rows={page.isPending ? undefined : (page.data?.events ?? [])}
          rowId={(event) => event.id}
          rowLabel={(event) => event.action}
          phone="stack"
          empty={
            <p class="px-4 py-3 text-sm text-fg-subtle">{t`Nothing recorded matches these filters.`}</p>
          }
          columns={[
            {
              id: "action",
              header: t`Action`,
              cell: (event) => <code class="font-mono text-sm">{event.action}</code>,
            },
            { id: "actor", header: t`Who`, width: "w-44", phone: "labelled", cell: actorName },
            {
              id: "entity",
              header: t`Entity`,
              phone: "labelled",
              cell: (event) => (
                <span class="flex min-w-0 flex-col">
                  <span class="text-sm text-fg-subtle">{event.entityType ?? "—"}</span>
                  <span class="truncate font-mono text-xs">{event.entityId ?? ""}</span>
                </span>
              ),
            },
            {
              id: "at",
              header: t`When`,
              width: "w-44",
              phone: "labelled",
              cell: (event) => formatDateTime(event.at),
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
