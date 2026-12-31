import type { PersonGrant } from "@audit/domain/admin/schema"
import type { UserId } from "@audit/domain/ids"
import type { ResourceRole } from "@audit/domain/roles"
import { Combobox } from "@audit/kit/select"
import { SettingsRow, SettingsSection } from "@audit/kit/settings"
import { DataTable } from "@audit/kit/table"
import { holds } from "@audit/web-core/admin"
import { callApi } from "@audit/web-core/api"
import { keys, membersQuery, projectsQuery, sessionQuery } from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import Lock from "lucide-solid/icons/lock"
import { createSignal, Show } from "solid-js"
import { Allowed, SettingsScreen } from "../settings/frame.tsx"
import { roleOptions } from "../settings/project-boards.tsx"
import { roleName } from "./people-shared.tsx"
import { kindWords } from "./trail-words.ts"

const accessName = (role: ResourceRole) =>
  roleOptions().find((option) => option.value === role)?.label ?? role

/** Where a grant comes from, naming the team or the workspace role it came through. */
const sourceName = (grant: PersonGrant) =>
  grant.source === "direct"
    ? t`Direct`
    : grant.source === "team"
      ? t`Team: ${grant.teamName ?? ""}`
      : grant.source === "role" && grant.principalRole !== null
        ? t`Role: ${roleName(grant.principalRole)}`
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
      >
        <SettingsSection title={t`By person`} description={t`Everything one person can reach.`}>
          <SettingsRow label={t`Person`}>
            <Combobox
              label={t`Person`}
              hideLabel
              placeholder={t`Choose a person`}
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
                  id: "type",
                  header: t`Type`,
                  width: "w-28",
                  phone: "labelled",
                  cell: (grant) => kindWords(grant.entityType) || "—",
                },
                {
                  id: "role",
                  header: t`Role`,
                  width: "w-28",
                  phone: "labelled",
                  cell: (grant) => accessName(grant.role),
                },
                {
                  id: "source",
                  header: t`Through`,
                  width: "w-44",
                  phone: "labelled",
                  cell: (grant) => <span class="whitespace-nowrap">{sourceName(grant)}</span>,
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
              placeholder={t`Choose a project`}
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
                  cell: (entry) => accessName(entry.role),
                },
              ]}
            />
          </Show>
        </SettingsSection>
      </SettingsScreen>
    </Allowed>
  )
}
