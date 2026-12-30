import { Badge } from "@audit/kit/badge"
import { SettingsSection } from "@audit/kit/settings"
import { DataTable } from "@audit/kit/table"
import { entityActions } from "@audit/web-core/actions/entity"
import { holds } from "@audit/web-core/admin"
import { adminProjectsQuery, sessionQuery } from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import { useNavigate } from "@tanstack/solid-router"
import Lock from "lucide-solid/icons/lock"
import { actionEntries } from "../actions/entity-menu.tsx"
import { Allowed, SettingsScreen } from "../settings/frame.tsx"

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
                      class="block max-w-full min-w-0 truncate rounded-sm font-medium text-fg-strong underline-offset-2 hover:underline"
                      dir="auto"
                      title={project.name}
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
