import { Trans, useLingui } from "@lingui/react/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState, type FormEvent } from "react"
import type { AccessEntry, ProjectDetail } from "@audit/domain/projects/schema"
import {
  ResourceRoles,
  type PrincipalType,
  type ResourceRole,
  type WorkspaceRole,
} from "@audit/domain/roles"
import { Button } from "@audit/ui/button.tsx"
import { Label } from "@audit/ui/label.tsx"
import { Select } from "@audit/ui/select.tsx"
import { Switch } from "@audit/ui/switch.tsx"
import {
  Table,
  TableActionsCell,
  TableActionsHead,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@audit/ui/table.tsx"
import { callApi } from "@audit/web-core/api"
import { membersQuery, projectAccessQuery, teamsQuery } from "@audit/web-core/queries"
import { ErrorMessage, LoadingRows, SettingsCard } from "../feedback.tsx"
import { invalidateProject } from "@audit/web-core/projects/invalidate"
import { principalTypes, useSettingsLabels, workspaceRoles } from "./options.ts"

export function AccessSection({ project }: { readonly project: ProjectDetail }) {
  const { t } = useLingui()
  const labels = useSettingsLabels()
  const queryClient = useQueryClient()
  const access = useQuery(projectAccessQuery(project.id))
  const members = useQuery(membersQuery)
  const teams = useQuery(teamsQuery)
  const [principalType, setPrincipalType] = useState<PrincipalType>("user")
  const [principalId, setPrincipalId] = useState("")
  const [role, setRole] = useState<ResourceRole>("viewer")

  const refresh = () => invalidateProject(queryClient, project.id)

  const restrict = useMutation({
    mutationFn: (restricted: boolean) =>
      callApi((api) =>
        api.projects.setRestricted({ params: { projectId: project.id }, payload: { restricted } }),
      ),
    onSuccess: refresh,
  })

  const grant = useMutation({
    mutationFn: () =>
      callApi((api) =>
        api.projects.grant({
          params: { projectId: project.id },
          payload: { principalType, principalId, role },
        }),
      ),
    onSuccess: async () => {
      setPrincipalId("")
      await refresh()
    },
  })

  const revoke = useMutation({
    mutationFn: (entry: AccessEntry) =>
      callApi((api) =>
        api.projects.revoke({
          params: { projectId: project.id },
          payload: { principalType: entry.principalType, principalId: entry.principalId },
        }),
      ),
    onSuccess: refresh,
  })

  const error = restrict.error ?? grant.error ?? revoke.error

  const principalName = (entry: AccessEntry): string => {
    switch (entry.principalType) {
      case "user":
        return (
          members.data?.find((member) => member.userId === entry.principalId)?.displayName ??
          entry.principalId
        )
      case "team":
        return teams.data?.find((team) => team.id === entry.principalId)?.name ?? entry.principalId
      case "role":
        return labels.workspaceRole[entry.principalId as WorkspaceRole] ?? entry.principalId
    }
  }

  const options: ReadonlyArray<{ readonly value: string; readonly label: string }> = (() => {
    switch (principalType) {
      case "user":
        return (members.data ?? []).map((member) => ({
          value: member.userId,
          label: member.displayName,
        }))
      case "team":
        return (teams.data ?? []).map((team) => ({ value: team.id, label: team.name }))
      case "role":
        return workspaceRoles.map((workspaceRole) => ({
          value: workspaceRole,
          label: labels.workspaceRole[workspaceRole],
        }))
    }
  })()

  const onGrant = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    grant.mutate()
  }

  return (
    <SettingsCard title={t`Access`} description={t`Who can see and manage this project.`}>
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <Label htmlFor="project-restricted">
            <Trans>Restricted</Trans>
          </Label>
          <p className="text-sm text-fg-muted">
            <Trans>Only the people and teams listed below can see a restricted project.</Trans>
          </p>
        </div>
        <Switch
          id="project-restricted"
          checked={project.visibility === "restricted"}
          disabled={restrict.isPending}
          onCheckedChange={(restricted) => restrict.mutate(restricted)}
        />
      </div>

      {access.isPending && <LoadingRows rows={2} />}
      {access.isError && (
        <ErrorMessage error={access.error} onRetry={() => void access.refetch()} />
      )}
      {access.data !== undefined &&
        (access.data.length === 0 ? (
          <p className="rounded-md border border-dashed border-line px-3 py-4 text-center text-sm text-fg-muted">
            <Trans>No explicit grants.</Trans>
          </p>
        ) : (
          <div className="rounded-md border border-hairline">
            <Table stacked aria-label={t`Grants`}>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="w-full">
                    <Trans>Principal</Trans>
                  </TableHead>
                  <TableHead>
                    <Trans>Role</Trans>
                  </TableHead>
                  <TableActionsHead label={t`Actions`} />
                </TableRow>
              </TableHeader>
              <TableBody>
                {access.data.map((entry) => {
                  const name = principalName(entry)
                  return (
                    <TableRow key={`${entry.principalType}:${entry.principalId}`}>
                      <TableCell className="whitespace-normal">
                        <span className="font-medium">{name}</span>
                        <span className="ms-2 text-sm text-fg-muted">
                          {labels.principalType[entry.principalType]}
                        </span>
                      </TableCell>
                      <TableCell label={t`Role`}>{labels.resourceRole[entry.role]}</TableCell>
                      <TableActionsCell>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={revoke.isPending}
                          aria-label={t`Revoke access for ${name}`}
                          onClick={() => revoke.mutate(entry)}
                        >
                          <Trans>Revoke</Trans>
                        </Button>
                      </TableActionsCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>
        ))}

      <form className="grid gap-3 sm:grid-cols-2" onSubmit={onGrant}>
        <div className="space-y-2">
          <Label htmlFor="grant-type">
            <Trans>Grant to</Trans>
          </Label>
          <Select
            value={principalType}
            onValueChange={(value) => {
              setPrincipalType(value as PrincipalType)
              setPrincipalId("")
            }}
            id="grant-type"
            className="w-full"
            options={principalTypes.map((type) => ({
              value: type,
              label: labels.principalType[type],
            }))}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="grant-role">
            <Trans>Role</Trans>
          </Label>
          <Select
            value={role}
            onValueChange={(value) => setRole(value as ResourceRole)}
            id="grant-role"
            className="w-full"
            options={ResourceRoles.map((resourceRole) => ({
              value: resourceRole,
              label: labels.resourceRole[resourceRole],
            }))}
          />
        </div>
        <div className="space-y-2 sm:col-span-2">
          <Label htmlFor="grant-principal">
            <Trans>Principal</Trans>
          </Label>
          <div className="flex flex-wrap gap-2">
            <Select
              value={principalId}
              onValueChange={setPrincipalId}
              id="grant-principal"
              className="min-w-0 flex-1"
              placeholder={t`Choose`}
              options={options.map((option) => ({ value: option.value, label: option.label }))}
            />
            <Button
              type="submit"
              variant="outline"
              disabled={principalId === "" || grant.isPending}
            >
              <Trans>Grant access</Trans>
            </Button>
          </div>
        </div>
      </form>
      {error !== null && <ErrorMessage error={error} />}
    </SettingsCard>
  )
}
