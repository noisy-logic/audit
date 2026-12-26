import { t as tMacro } from "@lingui/core/macro"
import { Plural, Trans, useLingui } from "@lingui/react/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { createFileRoute, Link } from "@tanstack/react-router"
import { Schema } from "effect"
import { useState, type FormEvent } from "react"
import type { TeamId, UserId } from "@audit/domain/ids"
import type { Team } from "@audit/domain/identity/schema"
import { Badge } from "@audit/ui/badge.tsx"
import { Button } from "@audit/ui/button.tsx"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@audit/ui/dialog.tsx"
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@audit/ui/menu.tsx"
import { Select } from "@audit/ui/select.tsx"
import {
  Table,
  TableActionsCell,
  TableActionsHead,
  TableBody,
  TableCard,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@audit/ui/table.tsx"
import { Crown, MoreHorizontal, Pencil, Plus, UserMinus, Users } from "lucide-react"
import { EmptyState, ErrorMessage, LoadingRows, PageHeader } from "../components/feedback.tsx"
import { FilterBar, FilterOptions } from "../components/filter-bar.tsx"
import { TextField } from "../components/form.tsx"
import {
  StatusBadge,
  TableSkeleton,
  applySearchPatch,
  type SearchPatch,
} from "../components/settings/parts.tsx"
import { callApi } from "@audit/web-core/api"
import { keys, membersQuery, teamMembersQuery, teamsQuery } from "@audit/web-core/queries"
import { FIELD_LIMITS } from "@audit/web-core/forms"

const TeamsSearch = Schema.Struct({
  q: Schema.optionalKey(Schema.String),
  kind: Schema.optionalKey(Schema.Literals(["workspace", "project"])),
  /** The team whose members are open. */
  team: Schema.optionalKey(Schema.String),
})
type TeamsSearch = typeof TeamsSearch.Type

export const Route = createFileRoute("/_app/admin/teams")({
  validateSearch: Schema.toStandardSchemaV1(TeamsSearch),
  staticData: { crumb: () => ({ label: tMacro`Teams` }) },
  component: TeamsPage,
})

function TeamsPage() {
  const { t } = useLingui()
  const teams = useQuery(teamsQuery)
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const [creating, setCreating] = useState(false)
  const [renaming, setRenaming] = useState<Team | null>(null)

  const patch = (next: SearchPatch<TeamsSearch>) =>
    void navigate({ search: (previous) => applySearchPatch(previous, next), replace: true })
  const clear = () => patch({ q: undefined, kind: undefined })

  const kindLabel = { workspace: t`Workspace`, project: t`Project` } as const
  const all = teams.data ?? []
  const text = search.q?.toLocaleLowerCase()
  const shown = all.filter(
    (team) =>
      (search.kind === undefined || team.kind === search.kind) &&
      (text === undefined ||
        team.name.toLocaleLowerCase().includes(text) ||
        team.slug.includes(text)),
  )
  const selected = all.find((team) => team.id === search.team)

  const newTeam = (
    <Button onClick={() => setCreating(true)}>
      <Plus aria-hidden="true" />
      <Trans>New team</Trans>
    </Button>
  )

  return (
    <>
      <PageHeader
        title={t`Teams`}
        description={t`Groups of members used for access and notifications.`}
        actions={all.length > 0 ? newTeam : undefined}
      />
      {teams.isError ? (
        <ErrorMessage error={teams.error} onRetry={() => void teams.refetch()} />
      ) : teams.data !== undefined && all.length === 0 ? (
        <EmptyState
          icon={Users}
          title={t`No teams yet`}
          description={t`Teams group people so you can share projects and mention them at once.`}
          action={newTeam}
        />
      ) : (
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <div className="min-w-0">
            <FilterBar
              label={t`Team filters`}
              search={{
                label: t`Search teams`,
                value: search.q ?? "",
                onChange: (value) => patch({ q: value === "" ? undefined : value }),
              }}
              filters={[
                {
                  id: "kind",
                  label: t`Kind`,
                  value: search.kind === undefined ? undefined : kindLabel[search.kind],
                  onClear: () => patch({ kind: undefined }),
                  editor: (close) => (
                    <FilterOptions
                      label={t`Kind`}
                      options={[
                        { value: "workspace", label: kindLabel.workspace },
                        { value: "project", label: kindLabel.project },
                      ]}
                      value={search.kind}
                      onPick={(value) => {
                        patch({ kind: value === "project" ? "project" : "workspace" })
                        close()
                      }}
                    />
                  ),
                },
              ]}
              onClear={clear}
            />
            <TableCard
              footer={
                teams.data === undefined ? undefined : (
                  <span>
                    {shown.length === all.length ? (
                      <Plural value={all.length} one="# team" other="# teams" />
                    ) : (
                      <Trans>
                        {shown.length} of <Plural value={all.length} one="# team" other="# teams" />
                      </Trans>
                    )}
                  </span>
                )
              }
            >
              {teams.isPending ? (
                <TableSkeleton rows={4} label={t`Loading teams`} />
              ) : shown.length === 0 ? (
                <div className="p-4">
                  <EmptyState size="sm" icon={Users} title={t`No teams match these filters.`} />
                  <Button variant="outline" size="sm" onClick={clear}>
                    <Trans>Clear filters</Trans>
                  </Button>
                </div>
              ) : (
                <Table stacked aria-label={t`Teams`}>
                  <TableHeader>
                    <TableRow>
                      <TableHead>
                        <Trans>Team</Trans>
                      </TableHead>
                      <TableHead>
                        <Trans>Kind</Trans>
                      </TableHead>
                      <TableHead className="text-end">
                        <Trans>Members</Trans>
                      </TableHead>
                      <TableActionsHead label={t`Actions`} />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {shown.map((team) => {
                      const current = team.id === search.team
                      return (
                        <TableRow key={team.id} aria-selected={current}>
                          <TableCell label={t`Team`} className="max-w-72">
                            <Link
                              to="/admin/teams"
                              search={{ ...search, team: team.id }}
                              replace
                              aria-current={current ? "true" : undefined}
                              className="block truncate font-medium text-fg underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-focus"
                            >
                              {team.name}
                            </Link>
                            <div className="truncate font-mono text-sm text-fg-muted">
                              {team.slug}
                            </div>
                          </TableCell>
                          <TableCell label={t`Kind`}>
                            <Badge variant="outline">{kindLabel[team.kind]}</Badge>
                          </TableCell>
                          <TableCell
                            label={t`Members`}
                            showLabel
                            className="text-end tabular-nums max-sm:text-start"
                          >
                            {team.memberCount}
                          </TableCell>
                          <TableActionsCell>
                            <Menu>
                              <MenuTrigger
                                render={
                                  <Button
                                    variant="ghost"
                                    size="icon"
                                    aria-label={t`Actions for team ${team.name}`}
                                  />
                                }
                              >
                                <MoreHorizontal aria-hidden="true" />
                              </MenuTrigger>
                              <MenuContent align="end">
                                <MenuItem onClick={() => patch({ team: team.id })}>
                                  <Users aria-hidden="true" />
                                  <Trans>Manage members</Trans>
                                </MenuItem>
                                <MenuItem onClick={() => setRenaming(team)}>
                                  <Pencil aria-hidden="true" />
                                  <Trans>Rename</Trans>
                                </MenuItem>
                              </MenuContent>
                            </Menu>
                          </TableActionsCell>
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              )}
            </TableCard>
          </div>
          {teams.isPending ? (
            <LoadingRows rows={4} />
          ) : selected === undefined ? (
            <EmptyState
              icon={Users}
              title={t`No team selected`}
              description={t`Choose a team to see and manage its members.`}
            />
          ) : (
            <TeamMembers key={selected.id} team={selected} />
          )}
        </div>
      )}
      <TeamDialog
        open={creating || renaming !== null}
        team={renaming}
        onClose={() => {
          setCreating(false)
          setRenaming(null)
        }}
        onCreated={(id) => patch({ team: id })}
      />
    </>
  )
}

/** Creates a team, or renames one when `team` is set. */
function TeamDialog({
  open,
  team,
  onClose,
  onCreated,
}: {
  readonly open: boolean
  readonly team: Team | null
  readonly onClose: () => void
  readonly onCreated: (id: TeamId) => void
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent size="sm">
        {open && (
          <TeamForm key={team?.id ?? "new"} team={team} onDone={onClose} onCreated={onCreated} />
        )}
      </DialogContent>
    </Dialog>
  )
}

const slugify = (name: string) =>
  name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)

function TeamForm({
  team,
  onDone,
  onCreated,
}: {
  readonly team: Team | null
  readonly onDone: () => void
  readonly onCreated: (id: TeamId) => void
}) {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const [name, setName] = useState(team?.name ?? "")
  const [slug, setSlug] = useState(team?.slug ?? "")
  // A new team's slug follows its name until someone edits the slug.
  const [slugTouched, setSlugTouched] = useState(team !== null)

  const save = useMutation({
    mutationFn: async () => {
      const payload = { name: name.trim(), slug: slug.trim() }
      if (team === null) return callApi((api) => api.teams.create({ payload }))
      await callApi((api) => api.teams.update({ payload: { teamId: team.id, ...payload } }))
      return null
    },
    onSuccess: async (created) => {
      await queryClient.invalidateQueries({ queryKey: keys.teams })
      if (created !== null && typeof created === "object" && "id" in created) {
        onCreated(created.id as TeamId)
      }
      onDone()
    },
  })

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    save.mutate()
  }
  const unchanged = team !== null && name.trim() === team.name && slug.trim() === team.slug

  return (
    <form className="space-y-4" onSubmit={onSubmit}>
      <DialogHeader>
        <DialogTitle>{team === null ? t`New team` : t`Rename ${team.name}`}</DialogTitle>
        <DialogDescription>
          {team === null
            ? t`Add people after creating it.`
            : t`The slug is how people mention the team.`}
        </DialogDescription>
      </DialogHeader>
      <TextField
        name="name"
        label={t`Name`}
        required
        maxLength={FIELD_LIMITS.teamName}
        value={name}
        onChange={(event) => {
          setName(event.currentTarget.value)
          if (!slugTouched) setSlug(slugify(event.currentTarget.value))
        }}
      />
      <TextField
        name="slug"
        label={t`Slug`}
        required
        maxLength={FIELD_LIMITS.teamSlug}
        pattern="[a-z0-9]+(-[a-z0-9]+)*"
        hint={<Trans>Lowercase letters, digits and dashes.</Trans>}
        value={slug}
        onChange={(event) => {
          setSlugTouched(true)
          setSlug(event.currentTarget.value)
        }}
      />
      {save.error !== null && <ErrorMessage error={save.error} />}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          <Trans>Cancel</Trans>
        </Button>
        <Button type="submit" disabled={save.isPending || unchanged}>
          {team === null ? t`Create team` : t`Save`}
        </Button>
      </DialogFooter>
    </form>
  )
}

function TeamMembers({ team }: { readonly team: Team }) {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const members = useQuery(teamMembersQuery(team.id))
  const workspaceMembers = useQuery(membersQuery)
  const [userId, setUserId] = useState<UserId | null>(null)
  const [role, setRole] = useState<"member" | "lead">("member")

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: keys.team(team.id) })
    await queryClient.invalidateQueries({ queryKey: keys.teams })
  }

  const setMember = useMutation({
    mutationFn: (input: { readonly userId: UserId; readonly role: "member" | "lead" }) =>
      callApi((api) => api.teams.setMember({ payload: { teamId: team.id, ...input } })),
    onSuccess: async () => {
      setUserId(null)
      await refresh()
    },
  })

  const removeMember = useMutation({
    mutationFn: (memberId: UserId) =>
      callApi((api) => api.teams.removeMember({ payload: { teamId: team.id, userId: memberId } })),
    onSuccess: refresh,
  })

  const error = setMember.error ?? removeMember.error
  const inTeam = new Set(members.data?.map((member) => member.userId))
  const candidates = (workspaceMembers.data ?? []).filter(
    (member) => member.deactivatedAt === null && !inTeam.has(member.userId),
  )

  return (
    <section
      aria-labelledby="team-members"
      className="min-w-0 rounded-lg border border-hairline bg-surface"
    >
      <header className="border-b border-hairline p-4">
        <h2 id="team-members" className="text-lg font-semibold text-fg-strong">
          {team.name}
        </h2>
        <p className="text-fg-muted">
          <Trans>Manage who belongs to this team.</Trans>
        </p>
      </header>
      {members.isPending && (
        <div className="p-4">
          <LoadingRows rows={3} />
        </div>
      )}
      {members.isError && (
        <div className="p-4">
          <ErrorMessage error={members.error} onRetry={() => void members.refetch()} />
        </div>
      )}
      {members.data !== undefined && members.data.length === 0 && (
        <div className="px-4 pt-4">
          <EmptyState
            size="sm"
            icon={Users}
            title={t`Nobody is in this team yet. Add someone below.`}
          />
        </div>
      )}
      {members.data !== undefined && members.data.length > 0 && (
        <ul className="divide-y divide-hairline" aria-label={t`Team members`}>
          {members.data.map((member) => (
            <li key={member.userId} className="flex items-center justify-between gap-2 px-4 py-2">
              <span className="min-w-0 truncate">{member.displayName}</span>
              <div className="flex shrink-0 items-center gap-1">
                {member.role === "lead" ? (
                  <StatusBadge tone="info" icon={Crown}>
                    {t`Lead`}
                  </StatusBadge>
                ) : (
                  <span className="text-sm text-fg-muted">{t`Member`}</span>
                )}
                <Menu>
                  <MenuTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t`Actions for ${member.displayName}`}
                      />
                    }
                  >
                    <MoreHorizontal aria-hidden="true" />
                  </MenuTrigger>
                  <MenuContent align="end">
                    <MenuItem
                      onClick={() =>
                        setMember.mutate({
                          userId: member.userId,
                          role: member.role === "lead" ? "member" : "lead",
                        })
                      }
                    >
                      <Crown aria-hidden="true" />
                      {member.role === "lead" ? t`Make member` : t`Make lead`}
                    </MenuItem>
                    <MenuItem
                      variant="destructive"
                      onClick={() => removeMember.mutate(member.userId)}
                    >
                      <UserMinus aria-hidden="true" />
                      <Trans>Remove from team</Trans>
                    </MenuItem>
                  </MenuContent>
                </Menu>
              </div>
            </li>
          ))}
        </ul>
      )}
      <form
        className="grid gap-2 border-t border-hairline bg-elevated p-4 sm:grid-cols-[minmax(0,1fr)_8rem_auto]"
        aria-label={t`Add to team`}
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault()
          if (userId !== null) setMember.mutate({ userId, role })
        }}
      >
        <Select
          value={userId}
          onValueChange={(value) =>
            setUserId(candidates.find((member) => member.userId === value)?.userId ?? null)
          }
          aria-label={t`Person`}
          placeholder={candidates.length === 0 ? t`Everyone is in this team` : t`Choose a person`}
          disabled={candidates.length === 0}
          options={candidates.map((member) => ({
            value: member.userId,
            label: member.displayName,
          }))}
        />
        <Select
          value={role}
          onValueChange={(value) => setRole(value === "lead" ? "lead" : "member")}
          aria-label={t`Team role`}
          options={[
            { value: "member", label: t`Member` },
            { value: "lead", label: t`Lead` },
          ]}
        />
        <Button type="submit" variant="outline" disabled={userId === null || setMember.isPending}>
          <Plus aria-hidden="true" />
          <Trans>Add</Trans>
        </Button>
      </form>
      {error !== null && (
        <div className="px-4 pb-4">
          <ErrorMessage error={error} />
        </div>
      )}
    </section>
  )
}
