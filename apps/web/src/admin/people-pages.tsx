import type { Member, Team } from "@audit/domain/identity/schema"
import type { TeamId, UserId } from "@audit/domain/ids"
import type { Role } from "@audit/domain/roles/schema"
import { Badge } from "@audit/kit/badge"
import { Button } from "@audit/kit/button"
import { Checkbox } from "@audit/kit/choice"
import { ConfirmDialog, Dialog } from "@audit/kit/dialog"
import { Field, FieldError, Input, Textarea } from "@audit/kit/field"
import { Combobox, MultiSelect, Select } from "@audit/kit/select"
import { SettingsRow, SettingsSection } from "@audit/kit/settings"
import { DataTable } from "@audit/kit/table"
import { entityActions } from "@audit/web-core/actions/entity"
import {
  assignmentsQuery,
  grantablePermissions,
  holds,
  mayManageRole,
  pendingSignupsQuery,
  permissionsQuery,
  rolesQuery,
} from "@audit/web-core/admin"
import { callApi } from "@audit/web-core/api"
import { copyText } from "@audit/web-core/actions/run"
import { localized } from "@audit/web-core/extensions/text"
import { formatDate } from "@audit/web-core/format"
import { i18n } from "@audit/web-core/i18n"
import {
  invitesQuery,
  keys,
  membersQuery,
  projectsQuery,
  sessionQuery,
  teamMembersQuery,
  teamsQuery,
} from "@audit/web-core/queries"
import { withProof } from "@audit/web-core/reauth"
import { t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import { useNavigate } from "@tanstack/solid-router"
import Copy from "lucide-solid/icons/copy"
import Plus from "lucide-solid/icons/plus"
import { createMemo, createSignal, createUniqueId, For, Show } from "solid-js"
import { actionEntries } from "../actions/entity-menu.tsx"
import { Allowed, applyChange, SettingsScreen, usePending } from "../settings/frame.tsx"

const roleName = (role: Member["role"]) =>
  role === "owner"
    ? t`Owner`
    : role === "admin"
      ? t`Admin`
      : role === "member"
        ? t`Member`
        : t`Guest`

const roleTone = (role: Member["role"]) =>
  role === "owner" || role === "admin" ? ("info" as const) : ("neutral" as const)

/** Members and guests, with each one's actions; sign-ups waiting for approval above them. */
export const AdminMembersPage = () => {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const session = useQuery(() => sessionQuery)
  const members = useQuery(() => membersQuery)
  const signups = useQuery(() => ({
    ...pendingSignupsQuery,
    enabled: holds(session.data ?? undefined, "members.manage"),
  }))
  const [search, setSearch] = createSignal("")
  const [link, setLink] = createSignal<string>()

  const rows = createMemo(() => {
    const words = search().trim().toLowerCase()
    return (members.data ?? []).filter(
      (member) =>
        words === "" ||
        member.displayName.toLowerCase().includes(words) ||
        member.email.toLowerCase().includes(words),
    )
  })

  const menu = (member: Member) =>
    actionEntries(
      entityActions(
        { queryClient, navigate: (href) => void navigate({ href }) },
        { kind: "member", member, onResetLink: setLink },
        { me: session.data ?? undefined },
      ),
      (action) => action.run !== undefined || action.href !== undefined,
    )

  const decide = (id: string, approve: boolean) =>
    void applyChange(
      async () => {
        if (approve) {
          const approved = await callApi((api) =>
            api.admin.approveSignup({ params: { id: id as never } }),
          )
          setLink(approved.url)
        } else await callApi((api) => api.admin.rejectSignup({ params: { id: id as never } }))
        await queryClient.invalidateQueries({ queryKey: pendingSignupsQuery.queryKey })
      },
      approve ? t`Sign-up approved` : t`Sign-up rejected`,
    )

  return (
    <Allowed when={holds(session.data ?? undefined, "members.manage")} title={t`Members`}>
      <SettingsScreen
        title={t`Members`}
        description={t`Everyone in the workspace, their role and how they sign in.`}
        wide
      >
        <Show when={(signups.data ?? []).length > 0}>
          <SettingsSection
            title={t`Waiting for approval`}
            description={t`People who asked to join from an allowed domain.`}
          >
            <For each={signups.data}>
              {(signup) => (
                <SettingsRow
                  label={<span dir="auto">{signup.name ?? signup.email}</span>}
                  description={`${signup.email} · ${formatDate(signup.requestedAt)}`}
                >
                  <Button size="sm" onClick={() => decide(signup.id, false)}>
                    {t`Reject`}
                  </Button>
                  <Button size="sm" variant="primary" onClick={() => decide(signup.id, true)}>
                    {t`Approve`}
                  </Button>
                </SettingsRow>
              )}
            </For>
          </SettingsSection>
        </Show>
        <SettingsSection
          title={t`People`}
          description={t`Change a role, sign someone out or deactivate them from their row's menu.`}
          action={
            <Input
              type="search"
              size="sm"
              aria-label={t`Search members`}
              placeholder={t`Search members`}
              value={search()}
              onInput={(event) => setSearch(event.currentTarget.value)}
            />
          }
        >
          <DataTable
            label={t`Members`}
            rows={members.isPending ? undefined : rows()}
            rowId={(member) => member.userId}
            rowLabel={(member) => member.displayName}
            phone="stack"
            rowMenu={menu}
            columns={[
              {
                id: "name",
                header: t`Name`,
                cell: (member) => (
                  <span class="flex min-w-0 flex-col">
                    <span class="truncate font-medium text-fg-strong" dir="auto">
                      {member.displayName}
                    </span>
                    <span class="truncate text-sm text-fg-subtle">{member.email}</span>
                  </span>
                ),
              },
              {
                id: "role",
                header: t`Role`,
                width: "w-28",
                cell: (member) => (
                  <Badge tone={roleTone(member.role)}>{roleName(member.role)}</Badge>
                ),
              },
              {
                id: "2fa",
                header: t`Two-factor`,
                width: "w-28",
                phone: "labelled",
                from: "lg",
                cell: (member) => (member.twoFactorEnabled ? t`On` : t`Off`),
              },
              {
                id: "status",
                header: t`Status`,
                width: "w-32",
                phone: "labelled",
                cell: (member) =>
                  member.deactivatedAt === null ? (
                    member.lastSeenAt === null ? (
                      t`Never signed in`
                    ) : (
                      formatDate(member.lastSeenAt)
                    )
                  ) : (
                    <Badge tone="warning">{t`Deactivated`}</Badge>
                  ),
              },
            ]}
          />
        </SettingsSection>
        <LinkDialog
          url={link()}
          title={t`Share this link`}
          description={t`Send it to the person yourself. It works once and expires.`}
          onClose={() => setLink(undefined)}
        />
      </SettingsScreen>
    </Allowed>
  )
}

/** A one-time link to hand over (an invite, a password reset), with a copy button. */
const LinkDialog = (props: {
  url: string | undefined
  title: string
  description: string
  onClose: () => void
}) => (
  <Dialog
    open={props.url !== undefined}
    onOpenChange={(open) => {
      if (!open) props.onClose()
    }}
    title={props.title}
    description={props.description}
    size="md"
    footer={<Button onClick={props.onClose}>{t`Done`}</Button>}
  >
    <LinkField url={props.url ?? ""} label={t`Link`} />
  </Dialog>
)

const LinkField = (props: { url: string; label: string }) => (
  <Field label={props.label}>
    <Input
      readOnly
      value={props.url}
      onFocus={(event) => event.currentTarget.select()}
      end={
        <Button
          size="sm"
          variant="ghost"
          icon={Copy}
          onClick={() => copyText(props.url, t`Link copied`)}
        >
          {t`Copy`}
        </Button>
      }
    />
  </Field>
)

/** Invites: create one by email with a role, teams and projects; list and revoke them. */
export const AdminInvitesPage = () => {
  const queryClient = useQueryClient()
  const session = useQuery(() => sessionQuery)
  const invites = useQuery(() => invitesQuery)
  const teams = useQuery(() => teamsQuery)
  const emailId = createUniqueId()
  const [email, setEmail] = createSignal("")
  const [role, setRole] = createSignal<"member" | "guest">("member")
  const [teamIds, setTeamIds] = createSignal<Array<string>>([])
  const [days, setDays] = createSignal("7")
  const [created, setCreated] = createSignal<string>()
  const [error, setError] = createSignal<string>()
  const [revoking, setRevoking] = createSignal<string | null>(null)
  const [pending, run] = usePending()
  const refresh = () => queryClient.invalidateQueries({ queryKey: keys.invites })
  const may = () =>
    holds(session.data ?? undefined, "invites.manage") ||
    holds(session.data ?? undefined, "invites.create")

  const create = (event: SubmitEvent) => {
    event.preventDefault()
    setError(undefined)
    void run(async () => {
      try {
        const result = await callApi((api) =>
          api.invites.create({
            payload: {
              email: email().trim(),
              role: role(),
              teamIds: teamIds() as Array<TeamId>,
              expiresInHours: Number(days()) * 24,
            },
          }),
        )
        setCreated(result.url)
        setEmail("")
        setTeamIds([])
        await refresh()
      } catch {
        setError(t`Could not create the invite. Check the email address and try again.`)
      }
    })
  }

  const statusName = (status: string) =>
    status === "active"
      ? t`Active`
      : status === "used"
        ? t`Used`
        : status === "revoked"
          ? t`Revoked`
          : t`Expired`

  return (
    <Allowed when={may()} title={t`Invites`}>
      <SettingsScreen
        title={t`Invites`}
        description={t`Bring people in by email. Each invite is a link that works once.`}
        wide
      >
        <form onSubmit={create}>
          <SettingsSection
            title={t`New invite`}
            description={t`The link is shown here to copy; when email is set up it is mailed too.`}
            footer={
              <>
                <Show when={error()}>
                  <FieldError>{error()}</FieldError>
                </Show>
                <Button type="submit" variant="primary" loading={pending()}>
                  {t`Create invite`}
                </Button>
              </>
            }
          >
            <SettingsRow label={t`Email`} for={emailId}>
              <Input
                id={emailId}
                type="email"
                required
                class="sm:w-72"
                value={email()}
                onInput={(event) => setEmail(event.currentTarget.value)}
              />
            </SettingsRow>
            <SettingsRow
              label={t`Role`}
              description={t`Guests see only the projects and channels they are added to.`}
            >
              <Select
                label={t`Role`}
                hideLabel
                class="sm:w-48"
                value={role()}
                options={[
                  { value: "member", label: t`Member` },
                  { value: "guest", label: t`Guest` },
                ]}
                onChange={(value) => setRole(value as "member" | "guest")}
              />
            </SettingsRow>
            <SettingsRow label={t`Teams`} description={t`Optional.`}>
              <MultiSelect
                label={t`Teams`}
                hideLabel
                class="sm:w-72"
                value={teamIds()}
                options={(teams.data ?? []).map((team) => ({ value: team.id, label: team.name }))}
                onChange={setTeamIds}
              />
            </SettingsRow>
            <SettingsRow label={t`Expires after`}>
              <Select
                label={t`Expires after`}
                hideLabel
                class="sm:w-48"
                value={days()}
                options={[
                  { value: "1", label: t`1 day` },
                  { value: "7", label: t`7 days` },
                  { value: "30", label: t`30 days` },
                  { value: "90", label: t`90 days` },
                ]}
                onChange={setDays}
              />
            </SettingsRow>
            <Show when={created()}>
              {(url) => (
                <div class="px-4 py-3">
                  <LinkField url={url()} label={t`Invite link`} />
                </div>
              )}
            </Show>
          </SettingsSection>
        </form>
        <SettingsSection title={t`Sent invites`} description={t`Revoking stops the link at once.`}>
          <DataTable
            label={t`Invites`}
            rows={invites.isPending ? undefined : (invites.data ?? [])}
            rowId={(invite) => invite.id}
            rowLabel={(invite) => invite.email ?? t`Invite`}
            phone="stack"
            empty={<p class="px-4 py-3 text-sm text-fg-subtle">{t`No invites yet.`}</p>}
            columns={[
              { id: "email", header: t`Email`, cell: (invite) => invite.email ?? "—" },
              {
                id: "role",
                header: t`Role`,
                width: "w-24",
                phone: "labelled",
                cell: (invite) => roleName(invite.role),
              },
              {
                id: "status",
                header: t`Status`,
                width: "w-28",
                phone: "labelled",
                cell: (invite) => (
                  <Badge tone={invite.status === "active" ? "success" : "neutral"}>
                    {statusName(invite.status)}
                  </Badge>
                ),
              },
              {
                id: "expires",
                header: t`Expires`,
                width: "w-32",
                phone: "labelled",
                from: "lg",
                cell: (invite) => formatDate(invite.expiresAt),
              },
            ]}
            rowMenu={(invite) =>
              invite.status === "active"
                ? [{ label: t`Revoke`, danger: true, onSelect: () => setRevoking(invite.id) }]
                : []
            }
          />
        </SettingsSection>
        <ConfirmDialog
          open={revoking() !== null}
          onOpenChange={(open) => {
            if (!open) setRevoking(null)
          }}
          title={t`Revoke this invite?`}
          description={t`Its link stops working. Nobody who already joined is removed.`}
          confirmLabel={t`Revoke invite`}
          danger
          onConfirm={async () => {
            const id = revoking()
            if (id !== null)
              await applyChange(
                () =>
                  callApi((api) => api.invites.revoke({ params: { inviteId: id as never } })).then(
                    refresh,
                  ),
                t`Invite revoked`,
              )
            setRevoking(null)
          }}
        />
      </SettingsScreen>
    </Allowed>
  )
}

const slugOf = (name: string) =>
  name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)

/** Teams: groups of people that are given access together. */
export const AdminTeamsPage = () => {
  const queryClient = useQueryClient()
  const session = useQuery(() => sessionQuery)
  const teams = useQuery(() => teamsQuery)
  const [editing, setEditing] = createSignal<Team | "new" | null>(null)
  const [open, setOpen] = createSignal<Team | null>(null)

  return (
    <Allowed when={holds(session.data ?? undefined, "teams.manage")} title={t`Teams`}>
      <SettingsScreen
        title={t`Teams`}
        description={t`Groups of people given access to projects together.`}
        actions={
          <Button variant="primary" icon={Plus} collapse onClick={() => setEditing("new")}>
            {t`New team`}
          </Button>
        }
        wide
      >
        <SettingsSection
          title={t`Workspace teams`}
          description={t`Open a team to change who is in it.`}
        >
          <DataTable
            label={t`Teams`}
            rows={teams.isPending ? undefined : (teams.data ?? [])}
            rowId={(team) => team.id}
            rowLabel={(team) => team.name}
            empty={<p class="px-4 py-3 text-sm text-fg-subtle">{t`No teams yet.`}</p>}
            columns={[
              {
                id: "name",
                header: t`Name`,
                cell: (team) => (
                  <button
                    type="button"
                    class="truncate rounded-sm text-start font-medium text-fg-strong underline-offset-2 hover:underline"
                    dir="auto"
                    onClick={() => setOpen(team)}
                  >
                    {team.name}
                  </button>
                ),
              },
              {
                id: "members",
                header: t`Members`,
                width: "w-28",
                align: "end",
                phone: "labelled",
                cell: (team) => <span class="tabular-nums">{team.memberCount}</span>,
              },
            ]}
            rowMenu={(team) => [
              { label: t`Manage members`, onSelect: () => setOpen(team) },
              { label: t`Rename`, onSelect: () => setEditing(team) },
            ]}
          />
        </SettingsSection>
        <TeamDialog
          team={editing()}
          onClose={() => setEditing(null)}
          onSaved={() => queryClient.invalidateQueries({ queryKey: keys.teams })}
        />
        <TeamMembersDialog team={open()} onClose={() => setOpen(null)} />
      </SettingsScreen>
    </Allowed>
  )
}

const TeamDialog = (props: {
  team: Team | "new" | null
  onClose: () => void
  onSaved: () => Promise<unknown>
}) => {
  const formId = createUniqueId()
  const [name, setName] = createSignal("")
  const [pending, run] = usePending()
  const current = () => (props.team === "new" || props.team === null ? null : props.team)
  const value = () => name() || current()?.name || ""

  const submit = (event: SubmitEvent) => {
    event.preventDefault()
    const team = current()
    void run(async () => {
      const ok = await applyChange(
        () =>
          (team === null
            ? callApi((api) =>
                api.teams.create({ payload: { name: value().trim(), slug: slugOf(value()) } }),
              )
            : callApi((api) =>
                api.teams.update({
                  payload: { teamId: team.id, name: value().trim(), slug: slugOf(value()) },
                }),
              )
          ).then(props.onSaved),
        team === null ? t`Team created` : t`Team renamed`,
      )
      if (ok) {
        setName("")
        props.onClose()
      }
    })
  }

  return (
    <Dialog
      open={props.team !== null}
      onOpenChange={(open) => {
        if (!open) {
          setName("")
          props.onClose()
        }
      }}
      title={current() === null ? t`New team` : t`Rename team`}
      size="sm"
      footer={
        <>
          <Button onClick={props.onClose}>{t`Cancel`}</Button>
          <Button type="submit" form={formId} variant="primary" loading={pending()}>
            {current() === null ? t`Create team` : t`Save`}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit}>
        <Field label={t`Name`}>
          <Input
            required
            maxLength={80}
            value={value()}
            onInput={(event) => setName(event.currentTarget.value)}
          />
        </Field>
      </form>
    </Dialog>
  )
}

const TeamMembersDialog = (props: { team: Team | null; onClose: () => void }) => {
  const queryClient = useQueryClient()
  const members = useQuery(() => membersQuery)
  const people = useQuery(() => ({
    ...teamMembersQuery((props.team?.id ?? "") as TeamId),
    enabled: props.team !== null,
  }))
  const [adding, setAdding] = createSignal<string>()
  // `teams` is the prefix of every team's member list too.
  const refresh = () => queryClient.invalidateQueries({ queryKey: keys.teams })
  const candidates = () => {
    const inTeam = new Set((people.data ?? []).map((person) => person.userId))
    return (members.data ?? [])
      .filter((member) => member.deactivatedAt === null && !inTeam.has(member.userId))
      .map((member) => ({
        value: member.userId,
        label: member.displayName,
        description: member.email,
      }))
  }

  return (
    <Dialog
      open={props.team !== null}
      onOpenChange={(open) => {
        if (!open) props.onClose()
      }}
      title={t`Members of ${props.team?.name ?? ""}`}
      size="md"
      footer={<Button onClick={props.onClose}>{t`Done`}</Button>}
    >
      <div class="flex flex-col gap-4">
        <div class="flex items-end gap-2">
          <Combobox
            label={t`Add a person`}
            class="flex-1"
            value={adding()}
            options={candidates()}
            onChange={setAdding}
          />
          <Button
            disabled={adding() === undefined}
            onClick={() => {
              const team = props.team
              const userId = adding()
              if (team === null || userId === undefined) return
              void applyChange(
                () =>
                  callApi((api) =>
                    api.teams.setMember({
                      payload: { teamId: team.id, userId: userId as UserId, role: "member" },
                    }),
                  ).then(refresh),
                t`Added to the team`,
              ).then(() => setAdding(undefined))
            }}
          >
            {t`Add`}
          </Button>
        </div>
        <ul class="flex flex-col divide-y divide-hairline" aria-label={t`Team members`}>
          <For
            each={people.data}
            fallback={<li class="py-2 text-sm text-fg-subtle">{t`Nobody in this team yet.`}</li>}
          >
            {(person) => (
              <li class="flex items-center gap-3 py-2">
                <span class="min-w-0 flex-1 truncate" dir="auto">
                  {person.displayName}
                </span>
                <Select
                  label={t`Role in the team`}
                  hideLabel
                  size="sm"
                  class="w-32"
                  value={person.role}
                  options={[
                    { value: "member", label: t`Member` },
                    { value: "lead", label: t`Lead` },
                  ]}
                  onChange={(role) => {
                    const team = props.team
                    if (team !== null)
                      void applyChange(
                        () =>
                          callApi((api) =>
                            api.teams.setMember({
                              payload: {
                                teamId: team.id,
                                userId: person.userId,
                                role: role as "member" | "lead",
                              },
                            }),
                          ).then(refresh),
                        t`Role in the team changed`,
                      )
                  }}
                />
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    const team = props.team
                    if (team !== null)
                      void applyChange(
                        () =>
                          callApi((api) =>
                            api.teams.removeMember({
                              payload: { teamId: team.id, userId: person.userId },
                            }),
                          ).then(refresh),
                        t`Removed from the team`,
                      )
                  }}
                >
                  {t`Remove`}
                </Button>
              </li>
            )}
          </For>
        </ul>
      </div>
    </Dialog>
  )
}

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
  const kindName = (role: Role) =>
    role.kind === "builtin"
      ? t`Built-in`
      : role.kind === "component"
        ? t`From ${role.componentId ?? ""}`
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
        wide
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
                cell: kindName,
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
                cell: (entry) => formatDate(entry.createdAt),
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
                    : `${localized(permission.title, i18n.locale)} · ${permission.componentId}`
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
