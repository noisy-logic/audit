import { Trans, useLingui } from "@lingui/react/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState, type FormEvent } from "react"
import type { UserId } from "@audit/domain/ids"
import type { ProjectDetail, ProjectVisibility } from "@audit/domain/projects/schema"
import { ResourceRoles, type ResourceRole } from "@audit/domain/roles"
import { Button } from "@audit/ui/button.tsx"
import { Label } from "@audit/ui/label.tsx"
import { Select } from "@audit/ui/select.tsx"
import { callApi } from "@audit/web-core/api"
import { membersQuery } from "@audit/web-core/queries"
import { ErrorMessage, SettingsCard } from "../feedback.tsx"
import { TextField } from "../form.tsx"
import { invalidateProject } from "@audit/web-core/projects/invalidate"
import { useSettingsLabels } from "./options.ts"

const NO_LEAD = "none"

export function GeneralSection({ project }: { readonly project: ProjectDetail }) {
  const { t } = useLingui()
  const labels = useSettingsLabels()
  const queryClient = useQueryClient()
  const members = useQuery(membersQuery)
  const [name, setName] = useState(project.name)
  const [leadUserId, setLeadUserId] = useState<UserId | null>(project.leadUserId)
  const [visibility, setVisibility] = useState<ProjectVisibility>(project.visibility)
  const [memberRole, setMemberRole] = useState<ResourceRole>(project.memberRole)

  const save = useMutation({
    mutationFn: () =>
      callApi((api) =>
        api.projects.update({
          params: { projectId: project.id },
          payload: {
            name: name.trim(),
            leadUserId,
            visibility,
            memberRole,
            version: project.version,
          },
        }),
      ),
    onSuccess: () => invalidateProject(queryClient, project.id),
  })

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    save.mutate()
  }

  return (
    <SettingsCard
      title={t`General`}
      description={t`Name, lead, visibility and the default role of workspace members.`}
      onSubmit={onSubmit}
      footer={
        <Button type="submit" disabled={save.isPending || name.trim().length === 0}>
          <Trans>Save changes</Trans>
        </Button>
      }
    >
      <TextField
        name="name"
        label={t`Name`}
        required
        maxLength={120}
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <div className="space-y-2">
        <Label htmlFor="project-lead">
          <Trans>Lead</Trans>
        </Label>
        <Select
          value={leadUserId ?? NO_LEAD}
          onValueChange={(value) => setLeadUserId(value === NO_LEAD ? null : (value as UserId))}
          id="project-lead"
          className="w-full"
          options={[
            { value: NO_LEAD, label: t`No lead` },
            ...(members.data ?? []).map((member) => ({
              value: member.userId,
              label: member.displayName,
            })),
          ]}
        />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="project-visibility">
            <Trans>Visibility</Trans>
          </Label>
          <Select
            value={visibility}
            onValueChange={(value) => setVisibility(value as ProjectVisibility)}
            id="project-visibility"
            className="w-full"
            options={[
              { value: "workspace", label: labels.visibility.workspace },
              { value: "restricted", label: labels.visibility.restricted },
            ]}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="project-member-role">
            <Trans>Member role</Trans>
          </Label>
          <Select
            value={memberRole}
            onValueChange={(value) => setMemberRole(value as ResourceRole)}
            id="project-member-role"
            className="w-full"
            options={ResourceRoles.map((role) => ({
              value: role,
              label: labels.resourceRole[role],
            }))}
          />
        </div>
      </div>
      {save.error !== null && <ErrorMessage error={save.error} />}
    </SettingsCard>
  )
}
