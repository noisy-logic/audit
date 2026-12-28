import type { Team } from "@audit/domain/identity/schema"
import type { TeamId, UserId } from "@audit/domain/ids"
import { Button } from "@audit/kit/button"
import { Dialog } from "@audit/kit/dialog"
import { Field, Input } from "@audit/kit/field"
import { Combobox, Select } from "@audit/kit/select"
import { SettingsSection } from "@audit/kit/settings"
import { SkeletonText } from "@audit/kit/skeleton"
import { DataTable } from "@audit/kit/table"
import { holds } from "@audit/web-core/admin"
import { callApi } from "@audit/web-core/api"
import {
  keys,
  membersQuery,
  sessionQuery,
  teamMembersQuery,
  teamsQuery,
} from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import Plus from "lucide-solid/icons/plus"
import { createSignal, createUniqueId, For, Show } from "solid-js"
import { Allowed, applyChange, SettingsScreen, usePending } from "../settings/frame.tsx"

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
            phone="stack"
            empty={<p class="px-4 py-3 text-sm text-fg-subtle">{t`No teams yet.`}</p>}
            columns={[
              {
                id: "name",
                header: t`Name`,
                cell: (team) => (
                  <button
                    type="button"
                    class="block max-w-full truncate rounded-sm text-start font-medium text-fg-strong underline-offset-2 hover:underline"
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
  // Not read while pending: that would take the teams page under the dialog off the screen.
  const teamMembers = () => (people.isPending ? undefined : people.data)
  const candidates = () => {
    const inTeam = new Set((teamMembers() ?? []).map((person) => person.userId))
    return ((members.isPending ? undefined : members.data) ?? [])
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
            each={teamMembers()}
            fallback={
              <li class="py-2">
                <Show
                  when={people.isPending && props.team !== null}
                  fallback={
                    <span class="text-sm text-fg-subtle">{t`Nobody in this team yet.`}</span>
                  }
                >
                  <SkeletonText lines={3} />
                </Show>
              </li>
            }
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
