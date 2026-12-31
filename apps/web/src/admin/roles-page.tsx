import type { TeamId, UserId } from "@audit/domain/ids"
import type { Role } from "@audit/domain/roles/schema"
import { Badge } from "@audit/kit/badge"
import { Button } from "@audit/kit/button"
import { Checkbox } from "@audit/kit/choice"
import { ConfirmDialog, Dialog } from "@audit/kit/dialog"
import { Field, FieldError, Input, Textarea } from "@audit/kit/field"
import { Combobox, Select } from "@audit/kit/select"
import { SettingsSection } from "@audit/kit/settings"
import { DataTable } from "@audit/kit/table"
import {
  assignmentsQuery,
  grantablePermissions,
  holds,
  mayManageRole,
  permissionsQuery,
  rolesQuery,
} from "@audit/web-core/admin"
import { callApi } from "@audit/web-core/api"
import { enabledComponentsQuery } from "@audit/web-core/extensions/enabled"
import { localized } from "@audit/web-core/extensions/text"
import { formatDate } from "@audit/web-core/time"
import { i18n } from "@audit/web-core/i18n"
import { membersQuery, projectsQuery, sessionQuery, teamsQuery } from "@audit/web-core/queries"
import { withProof } from "@audit/web-core/reauth"
import { t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import Plus from "lucide-solid/icons/plus"
import { createSignal, createUniqueId, For, Show } from "solid-js"
import { Allowed, applyChange, SettingsScreen, usePending } from "../settings/frame.tsx"

/**
 * Roles and permissions: the built-in roles, components' and custom ones, each with its
 * permissions. A role can only be given permissions the person holds themselves.
 */
export const AdminRolesPage = () => {
  const queryClient = useQueryClient()
  const session = useQuery(() => sessionQuery)
  const roles = useQuery(() => rolesQuery)
  const catalog = useQuery(() => permissionsQuery)
  const assignments = useQuery(() => assignmentsQuery)
  const members = useQuery(() => membersQuery)
  const teams = useQuery(() => teamsQuery)
  const [editing, setEditing] = createSignal<Role | "new" | null>(null)
  const [assigning, setAssigning] = createSignal<Role | null>(null)
  const [deleting, setDeleting] = createSignal<Role | null>(null)
  const held = () => session.data?.permissions.workspace ?? []
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: rolesQuery.queryKey }),
      queryClient.invalidateQueries({ queryKey: assignmentsQuery.queryKey }),
    ])
  const text = (value: Role["name"]) => localized(value, i18n.locale)
  const permissionTitle = (id: string) => {
    const found = catalog.data?.find((permission) => permission.id === id)
    return found === undefined ? id : localized(found.title, i18n.locale)
  }
  const components = useComponentName()
  const kindName = (role: Role) =>
    role.kind === "builtin"
      ? t`Built-in`
      : role.kind === "component"
        ? t`From ${components(role.componentId ?? "")}`
        : t`Custom`

  return (
    <Allowed when={holds(session.data ?? undefined, "roles.manage")} title={t`Roles`}>
      <SettingsScreen
        title={t`Roles`}
        description={t`What each role may do. Components can bring permissions and roles of their own.`}
        actions={
          <Button variant="primary" icon={Plus} collapse onClick={() => setEditing("new")}>
            {t`New role`}
          </Button>
        }
      >
        <SettingsSection
          title={t`Roles and permissions`}
          description={t`You can give a role only permissions you hold yourself.`}
        >
          <DataTable
            label={t`Roles`}
            rows={roles.isPending ? undefined : (roles.data ?? [])}
            rowId={(role) => role.id}
            rowLabel={(role) => text(role.name)}
            phone="stack"
            columns={[
              {
                id: "name",
                header: t`Role`,
                cell: (role) => (
                  <span class="flex min-w-0 flex-col">
                    <span class="flex items-center gap-2">
                      <span class="truncate font-medium text-fg-strong">{text(role.name)}</span>
                      <Show when={role.pendingPermissions !== null}>
                        <Badge tone="warning">{t`Needs review`}</Badge>
                      </Show>
                    </span>
                    <span class="line-clamp-2 text-sm text-fg-subtle">
                      {role.permissions.map(permissionTitle).join(", ")}
                    </span>
                  </span>
                ),
              },
              {
                id: "kind",
                header: t`Kind`,
                width: "w-36",
                phone: "labelled",
                cell: (role) => <span class="whitespace-nowrap">{kindName(role)}</span>,
              },
              {
                id: "people",
                header: t`Assigned`,
                width: "w-24",
                align: "end",
                phone: "labelled",
                cell: (role) => <span class="tabular-nums">{role.assignmentCount}</span>,
              },
            ]}
            rowMenu={(role) =>
              mayManageRole(role, held())
                ? [
                    { label: t`Assign`, onSelect: () => setAssigning(role) },
                    ...(role.kind === "custom"
                      ? [{ label: t`Edit`, onSelect: () => setEditing(role) }]
                      : []),
                    ...(role.pendingPermissions !== null
                      ? [
                          {
                            label: t`Accept new permissions`,
                            onSelect: () =>
                              void applyChange(
                                () =>
                                  withProof("roles.manage", (headers) =>
                                    callApi(
                                      (api) => api.roles.confirm({ params: { roleId: role.id } }),
                                      undefined,
                                      headers,
                                    ),
                                  ).then(refresh),
                                t`Permissions accepted`,
                              ),
                          },
                        ]
                      : []),
                    ...(role.kind === "custom"
                      ? [
                          { type: "separator" as const },
                          { label: t`Delete`, danger: true, onSelect: () => setDeleting(role) },
                        ]
                      : []),
                  ]
                : []
            }
          />
        </SettingsSection>
        <SettingsSection
          title={t`Assignments`}
          description={t`Who holds a role besides their workspace role.`}
        >
          <DataTable
            label={t`Role assignments`}
            rows={assignments.isPending ? undefined : (assignments.data ?? [])}
            rowId={(entry) => entry.id}
            rowLabel={(entry) => entry.roleId}
            empty={<p class="px-4 py-3 text-sm text-fg-subtle">{t`No roles assigned yet.`}</p>}
            columns={[
              {
                id: "role",
                header: t`Role`,
                cell: (entry) => {
                  const role = roles.data?.find((candidate) => candidate.id === entry.roleId)
                  return role === undefined ? entry.roleId : text(role.name)
                },
              },
              {
                id: "who",
                header: t`Given to`,
                phone: "labelled",
                cell: (entry) =>
                  entry.userId !== null
                    ? (members.data?.find((member) => member.userId === entry.userId)
                        ?.displayName ?? "—")
                    : (teams.data?.find((team) => team.id === entry.teamId)?.name ?? "—"),
              },
              {
                id: "since",
                header: t`Since`,
                width: "w-32",
                phone: "labelled",
                from: "lg",
                cell: (entry) => (
                  <span class="whitespace-nowrap">{formatDate(entry.createdAt)}</span>
                ),
              },
            ]}
            rowMenu={(entry) => [
              {
                label: t`Remove`,
                danger: true,
                onSelect: () =>
                  void applyChange(
                    () =>
                      withProof("roles.manage", (headers) =>
                        callApi(
                          (api) => api.roles.unassign({ params: { assignmentId: entry.id } }),
                          undefined,
                          headers,
                        ),
                      ).then(refresh),
                    t`Assignment removed`,
                  ),
              },
            ]}
          />
        </SettingsSection>
        <RoleDialog
          role={editing()}
          grantable={grantablePermissions(catalog.data ?? [], held())}
          onClose={() => setEditing(null)}
          onSaved={refresh}
        />
        <AssignDialog role={assigning()} onClose={() => setAssigning(null)} onSaved={refresh} />
        <ConfirmDialog
          open={deleting() !== null}
          onOpenChange={(open) => {
            if (!open) setDeleting(null)
          }}
          title={t`Delete this role?`}
          description={t`Everyone who holds it loses its permissions now. Their workspace role stays.`}
          confirmLabel={t`Delete role`}
          danger
          onConfirm={async () => {
            const role = deleting()
            if (role !== null)
              await applyChange(
                () =>
                  withProof("roles.manage", (headers) =>
                    callApi(
                      (api) => api.roles.delete({ params: { roleId: role.id as never } }),
                      undefined,
                      headers,
                    ),
                  ).then(refresh),
                t`Role deleted`,
              )
            setDeleting(null)
          }}
        />
      </SettingsScreen>
    </Allowed>
  )
}

/** A component by its name while it is on, else by its id. */
const useComponentName = () => {
  const enabled = useQuery(() => enabledComponentsQuery)
  return (id: string) => enabled.data?.find((entry) => entry.id === id)?.name ?? id
}

const RoleDialog = (props: {
  role: Role | "new" | null
  grantable: ReadonlyArray<{
    id: string
    title: Role["name"]
    description: Role["name"]
    componentId: string | null
  }>
  onClose: () => void
  onSaved: () => Promise<unknown>
}) => {
  const formId = createUniqueId()
  const components = useComponentName()
  const [name, setName] = createSignal<string>()
  const [description, setDescription] = createSignal<string>()
  const [chosen, setChosen] = createSignal<ReadonlySet<string>>()
  const [error, setError] = createSignal<string>()
  const [pending, run] = usePending()
  const current = () => (props.role === "new" || props.role === null ? null : props.role)
  const picked = () => chosen() ?? new Set(current()?.permissions ?? [])
  const reset = () => {
    setName(undefined)
    setDescription(undefined)
    setChosen(undefined)
    setError(undefined)
  }

  const submit = (event: SubmitEvent) => {
    event.preventDefault()
    const role = current()
    const permissions = [...picked()] as Array<never>
    if (permissions.length === 0) {
      setError(t`Choose at least one permission.`)
      return
    }
    const payload = {
      name: (name() ?? (role === null ? "" : localized(role.name, i18n.locale))).trim(),
      description: description() ?? (role === null ? "" : localized(role.description, i18n.locale)),
      permissions,
    }
    void run(async () => {
      const ok = await applyChange(
        () =>
          withProof("roles.manage", (headers) =>
            role === null
              ? callApi((api) => api.roles.create({ payload }), undefined, headers)
              : callApi(
                  (api) => api.roles.update({ params: { roleId: role.id as never }, payload }),
                  undefined,
                  headers,
                ),
          ).then(props.onSaved),
        role === null ? t`Role created` : t`Role saved`,
      )
      if (ok) {
        reset()
        props.onClose()
      }
    })
  }

  return (
    <Dialog
      open={props.role !== null}
      onOpenChange={(open) => {
        if (!open) {
          reset()
          props.onClose()
        }
      }}
      title={current() === null ? t`New role` : t`Edit role`}
      description={t`Only permissions you hold are offered.`}
      size="lg"
      footer={
        <>
          <Button onClick={props.onClose}>{t`Cancel`}</Button>
          <Button type="submit" form={formId} variant="primary" loading={pending()}>
            {current() === null ? t`Create role` : t`Save`}
          </Button>
        </>
      }
    >
      <form id={formId} class="flex flex-col gap-4" onSubmit={submit}>
        <Field label={t`Name`}>
          <Input
            required
            maxLength={80}
            value={name() ?? (current() === null ? "" : localized(current()!.name, i18n.locale))}
            onInput={(event) => setName(event.currentTarget.value)}
          />
        </Field>
        <Field label={t`Description`} hint={t`Optional`}>
          <Textarea
            maxLength={500}
            rows={2}
            value={
              description() ??
              (current() === null ? "" : localized(current()!.description, i18n.locale))
            }
            onInput={(event) => setDescription(event.currentTarget.value)}
          />
        </Field>
        <fieldset class="flex flex-col gap-2">
          <legend class="mb-1 text-base font-medium text-fg">{t`Permissions`}</legend>
          <For
            each={props.grantable}
            fallback={
              <p class="text-sm text-fg-subtle">{t`You hold no permission a role may carry.`}</p>
            }
          >
            {(permission) => (
              <Checkbox
                label={
                  permission.componentId === null
                    ? localized(permission.title, i18n.locale)
                    : `${localized(permission.title, i18n.locale)} · ${components(permission.componentId)}`
                }
                description={localized(permission.description, i18n.locale)}
                checked={picked().has(permission.id)}
                onChange={(on) => {
                  const next = new Set(picked())
                  if (on) next.add(permission.id)
                  else next.delete(permission.id)
                  setChosen(next)
                }}
              />
            )}
          </For>
          <Show when={error()}>
            <FieldError>{error()}</FieldError>
          </Show>
        </fieldset>
      </form>
    </Dialog>
  )
}

const AssignDialog = (props: {
  role: Role | null
  onClose: () => void
  onSaved: () => Promise<unknown>
}) => {
  const formId = createUniqueId()
  const members = useQuery(() => membersQuery)
  const teams = useQuery(() => teamsQuery)
  const projects = useQuery(() => projectsQuery)
  const [who, setWho] = createSignal<string>()
  const [project, setProject] = createSignal("workspace")
  const [pending, run] = usePending()
  const options = () => [
    ...(members.data ?? [])
      .filter((member) => member.deactivatedAt === null && member.role !== "guest")
      .map((member) => ({
        value: `user:${member.userId}`,
        label: member.displayName,
        description: member.email,
      })),
    ...(teams.data ?? []).map((team) => ({
      value: `team:${team.id}`,
      label: team.name,
      description: t`Team`,
    })),
  ]

  const submit = (event: SubmitEvent) => {
    event.preventDefault()
    const role = props.role
    const target = who()
    if (role === null || target === undefined) return
    const [kind, id] = target.split(":") as [string, string]
    const payload = {
      roleId: role.id as never,
      ...(kind === "user" ? { userId: id as UserId } : { teamId: id as TeamId }),
      ...(project() === "workspace" ? {} : { projectId: project() as never }),
    }
    void run(async () => {
      const ok = await applyChange(
        () =>
          withProof("roles.manage", (headers) =>
            callApi((api) => api.roles.assign({ payload }), undefined, headers),
          ).then(props.onSaved),
        t`Role assigned`,
      )
      if (ok) {
        setWho(undefined)
        props.onClose()
      }
    })
  }

  return (
    <Dialog
      open={props.role !== null}
      onOpenChange={(open) => {
        if (!open) props.onClose()
      }}
      title={t`Assign ${props.role === null ? "" : localized(props.role.name, i18n.locale)}`}
      size="md"
      footer={
        <>
          <Button onClick={props.onClose}>{t`Cancel`}</Button>
          <Button
            type="submit"
            form={formId}
            variant="primary"
            loading={pending()}
            disabled={who() === undefined}
          >
            {t`Assign`}
          </Button>
        </>
      }
    >
      <form id={formId} class="flex flex-col gap-4" onSubmit={submit}>
        <Combobox label={t`Person or team`} value={who()} options={options()} onChange={setWho} />
        <Select
          label={t`Where`}
          value={project()}
          options={[
            { value: "workspace", label: t`The whole workspace` },
            ...(projects.data ?? [])
              .filter((entry) => !entry.metadataOnly && entry.name !== null)
              .map((entry) => ({ value: entry.id, label: entry.name! })),
          ]}
          onChange={setProject}
        />
      </form>
    </Dialog>
  )
}
