import type { TeamId, UserId } from "@audit/domain/ids"
import type { Member } from "@audit/domain/identity/schema"
import type { AccessEntry, BoardColumn, ColumnCategory, Label } from "@audit/domain/projects/schema"
import type { ResourceRole } from "@audit/domain/roles"
import { slugify } from "@audit/domain/projects/slug"
import { Button, IconButton } from "@audit/kit/button"
import { RadioGroup } from "@audit/kit/choice"
import { ConfirmDialog, TypedConfirmDialog } from "@audit/kit/dialog"
import { EachById } from "@audit/kit/each-by-id"
import { Input } from "@audit/kit/field"
import { Combobox, Select } from "@audit/kit/select"
import { SettingsRow, SettingsSection } from "@audit/kit/settings"
import { DataTable } from "@audit/kit/table"
import { projectArchivedNotice } from "@audit/web-core/actions/projects"
import { refusal } from "@audit/web-core/actions/run"
import { callApi } from "@audit/web-core/api"
import { errorKind } from "@audit/web-core/errors"
import { ReauthCancelled } from "@audit/web-core/reauth"
import { enabledComponentsQuery } from "@audit/web-core/extensions/enabled"
import {
  boardsQuery,
  keys,
  labelsQuery,
  membersQuery,
  projectAccessQuery,
  teamMembersQuery,
  teamsQuery,
} from "@audit/web-core/queries"
import { toast } from "@audit/web-core/toast"
import { t } from "@lingui/core/macro"
import { useQueries, useQuery, useQueryClient } from "@tanstack/solid-query"
import { useNavigate } from "@tanstack/solid-router"
import ArrowDown from "lucide-solid/icons/arrow-down"
import ArrowUp from "lucide-solid/icons/arrow-up"
import Plus from "lucide-solid/icons/plus"
import Trash from "lucide-solid/icons/trash"
import { createSignal, createUniqueId, For, Show } from "solid-js"
import { projectRights, useProject } from "../projects/project-context.tsx"
import { ComponentSettingsPanel } from "../components/component-settings.tsx"
import { DailyNotesSetting } from "../docs/daily-notes-setting.tsx"
import { useProjectTopBar } from "../projects/project-top-bar.tsx"
import { SchemaSettingsForm } from "../store/schema-form.tsx"
import { roleName } from "../admin/people-shared.tsx"
import { Allowed, applyChange, SettingsScreen, usePending } from "./frame.tsx"
import { BoardPicker, BoardsSection, focusInRow, roleOptions } from "./project-boards.tsx"
import { holdFocus } from "../lib/hold-focus.ts"

/** The lead's picker value for "no lead". */
const NO_LEAD = "none"

const categoryOptions = (): ReadonlyArray<{ value: ColumnCategory; label: string }> => [
  { value: "backlog", label: t`Backlog` },
  { value: "todo", label: t`To do` },
  { value: "in_progress", label: t`In progress` },
  { value: "done", label: t`Done` },
  { value: "canceled", label: t`Canceled` },
]

/**
 * A project's settings, for its managers: name and address, visibility, people and teams, the
 * board's columns, labels, the components' project settings, archiving and deleting.
 */
export const ProjectSettingsPage = () => {
  const project = useProject()
  useProjectTopBar({ project, page: () => t`Settings`, path: () => "settings" })
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const nameId = createUniqueId()
  const [name, setName] = createSignal<string>()
  const [deleting, setDeleting] = createSignal(false)
  const [archiving, setArchiving] = createSignal(false)
  const [pending, run] = usePending()
  const components = useQuery(() => enabledComponentsQuery)
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: keys.projects }),
      queryClient.invalidateQueries({ queryKey: keys.project(project().id) }),
    ])
  const typed = () => name() ?? project().name ?? ""
  const newSlug = () => slugify(typed().trim())
  const renamed = () => name() !== undefined && typed().trim() !== project().name

  const rename = (event: SubmitEvent) => {
    event.preventDefault()
    void run(async () => {
      if (
        await applyChange(
          () =>
            callApi((api) =>
              api.projects.update({
                params: { projectId: project().id },
                payload: { name: typed().trim() },
              }),
            ).then(refresh),
          t`Project renamed`,
        )
      )
        setName(undefined)
    })
  }

  const members = useQuery(() => membersQuery)
  const update = (
    payload: {
      visibility?: "workspace" | "restricted"
      memberRole?: ResourceRole
      leadUserId?: UserId | null
    },
    success: string,
  ) =>
    void applyChange(
      () =>
        callApi((api) =>
          api.projects.update({ params: { projectId: project().id }, payload }),
        ).then(refresh),
      success,
    )

  return (
    <Allowed when={projectRights(project()).manage} title={t`Project settings`}>
      <SettingsScreen
        title={t`Project settings`}
        ownTopBar
        description={t`How ${project().name ?? ""} is named, who is in it and how its board is laid out.`}
      >
        <form onSubmit={rename}>
          <SettingsSection
            title={t`Name`}
            description={t`The name gives the project its address and the names of its tasks.`}
          >
            <SettingsRow
              label={t`Project name`}
              for={nameId}
              description={
                renamed() && newSlug() !== project().slug
                  ? t`New address: /p/${newSlug()}. The old address /p/${project().slug ?? ""} keeps working and leads here.`
                  : t`Address: /p/${project().slug ?? ""}`
              }
            >
              {/* A text field has its own Save beside it. */}
              <div class="flex flex-wrap items-center gap-2">
                <Input
                  id={nameId}
                  class="min-w-0 flex-1 sm:w-72 sm:flex-none"
                  required
                  maxLength={120}
                  value={typed()}
                  onInput={(event) => setName(event.currentTarget.value)}
                />
                <Button type="submit" variant="primary" disabled={!renamed()} loading={pending()}>
                  {t`Rename`}
                </Button>
              </div>
            </SettingsRow>
          </SettingsSection>
        </form>

        <SettingsSection
          title={t`Lead`}
          description={t`The person who answers for the project. Shown on the projects list.`}
        >
          <SettingsRow label={t`Project lead`}>
            <Combobox
              label={t`Project lead`}
              hideLabel
              class="sm:w-72"
              value={project().leadUserId ?? NO_LEAD}
              options={[
                { value: NO_LEAD, label: t`No lead` },
                ...(members.data ?? [])
                  .filter((member) => member.deactivatedAt === null)
                  .map((member) => ({
                    value: member.userId,
                    label: member.displayName,
                    description: member.email,
                  })),
              ]}
              onChange={(value) =>
                update({ leadUserId: value === NO_LEAD ? null : (value as UserId) }, t`Saved`)
              }
            />
          </SettingsRow>
        </SettingsSection>

        <SettingsSection
          title={t`Visibility`}
          description={t`Applies at once. Admins always see that a restricted project exists, not what is inside.`}
        >
          <div class="px-4 py-3">
            <RadioGroup
              label={t`Who can see it`}
              value={project().visibility}
              onChange={(value) =>
                update({ visibility: value as "workspace" | "restricted" }, t`Visibility changed`)
              }
              options={[
                { value: "workspace", label: t`Everyone in the workspace` },
                { value: "restricted", label: t`Only people added to it` },
              ]}
            />
          </div>
          <Show when={project().visibility === "workspace"}>
            <SettingsRow
              label={t`Role of everyone else in the workspace`}
              description={t`What members not added below may do in the project.`}
            >
              <Select
                label={t`Role of everyone else in the workspace`}
                hideLabel
                class="sm:w-48"
                value={project().memberRole}
                options={roleOptions()}
                onChange={(value) => update({ memberRole: value as ResourceRole }, t`Role changed`)}
              />
            </SettingsRow>
          </Show>
        </SettingsSection>

        <PeopleSection />
        <BoardsSection />
        <ColumnsSection />
        <LabelsSection />
        <DailyNotesSetting projectId={project().id} />

        <For
          each={(components.data ?? []).filter(
            (component) =>
              component.contributes.settings?.project !== undefined ||
              component.contributes.settings?.panels?.includes("project") === true,
          )}
        >
          {(component) => (
            <>
              <Show when={component.contributes.settings?.project !== undefined}>
                <SchemaSettingsForm
                  componentId={component.id}
                  scope="project"
                  projectId={project().id}
                  title={component.name}
                />
              </Show>
              <Show when={component.contributes.settings?.panels?.includes("project") === true}>
                <ComponentSettingsPanel
                  componentId={component.id}
                  scope="project"
                  projectId={project().id}
                />
              </Show>
            </>
          )}
        </For>

        <SettingsSection
          title={t`Archive or delete`}
          description={t`Archiving keeps everything read-only; deleting removes it for everyone.`}
        >
          <SettingsRow
            label={project().status === "active" ? t`Archive project` : t`Restore project`}
            description={
              project().status === "active"
                ? t`Nobody can change its tasks until it is restored. It leaves the sidebar.`
                : t`Its tasks can be changed again.`
            }
          >
            <Show
              when={project().status === "active"}
              fallback={
                <Button
                  onClick={() =>
                    void applyChange(
                      () =>
                        callApi((api) =>
                          api.projects.unarchive({ params: { projectId: project().id } }),
                        ).then(refresh),
                      t`Project restored`,
                    )
                  }
                >
                  {t`Restore`}
                </Button>
              }
            >
              <Button onClick={() => setArchiving(true)}>{t`Archive`}</Button>
            </Show>
          </SettingsRow>
          <SettingsRow
            label={t`Delete project`}
            description={t`Its board, tasks and docs go to the trash and are removed for good after the retention period.`}
          >
            <Button variant="secondary-destructive" onClick={() => setDeleting(true)}>
              {t`Delete`}
            </Button>
          </SettingsRow>
        </SettingsSection>

        <ConfirmDialog
          open={archiving()}
          onOpenChange={setArchiving}
          title={t`Archive ${project().name ?? ""}?`}
          description={t`Its tasks become read-only for everyone until a manager restores it.`}
          confirmLabel={t`Archive project`}
          onConfirm={async () => {
            // As `applyChange`, but its notice offers Undo.
            try {
              await callApi((api) =>
                api.projects.archive({ params: { projectId: project().id } }),
              ).then(refresh)
              projectArchivedNotice(queryClient, project().id)
            } catch (error) {
              if (!(error instanceof ReauthCancelled))
                toast({ title: refusal(error), tone: "error" })
            }
            setArchiving(false)
          }}
        />
        <TypedConfirmDialog
          open={deleting()}
          onOpenChange={setDeleting}
          title={t`Delete ${project().name ?? ""}?`}
          description={t`Its board, tasks and docs are deleted for everyone. An admin can restore it until the retention period ends. Type the project's name to confirm.`}
          name={project().name ?? ""}
          confirmLabel={t`Delete project`}
          onConfirm={async () => {
            const ok = await applyChange(
              () =>
                callApi((api) =>
                  api.projects.delete({
                    params: { projectId: project().id },
                    payload: { confirm: project().name ?? "" },
                  }),
                ),
              t`Project deleted`,
            )
            setDeleting(false)
            if (ok) {
              await navigate({ to: "/projects" })
              await queryClient.invalidateQueries({ queryKey: keys.projects })
            }
          }}
        />
      </SettingsScreen>
    </Allowed>
  )
}

/** The project roles from least to most: rights add up, the widest grant wins. */
const RANK: Readonly<Record<ResourceRole, number>> = {
  viewer: 0,
  commenter: 1,
  editor: 2,
  manager: 3,
}

/** A grant's name as people read it: a workspace role by its label ("Member", not "member"). */
const principalLabel = (entry: AccessEntry) =>
  entry.principalType === "role" && WORKSPACE_ROLES.includes(entry.principalId)
    ? roleName(entry.principalId as Member["role"])
    : entry.principalName

const WORKSPACE_ROLES: ReadonlyArray<string> = ["owner", "admin", "member", "guest"]

const PeopleSection = () => {
  const project = useProject()
  const queryClient = useQueryClient()
  const access = useQuery(() => projectAccessQuery(project().id))
  const members = useQuery(() => membersQuery)
  const teams = useQuery(() => teamsQuery)
  const [who, setWho] = createSignal<string>()
  const [role, setRole] = createSignal<ResourceRole>("editor")
  /** The project's grants to teams, and who is in each of those teams. */
  const teamGrants = () => (access.data ?? []).filter((grant) => grant.principalType === "team")
  const teamMembers = useQueries(() => ({
    queries: teamGrants().map((grant) => teamMembersQuery(grant.principalId as TeamId)),
  }))
  /**
   * The widest role a person has in the project through their workspace role or one of their
   * teams, when it is wider than the one given to them here: rights add up, so theirs then adds
   * nothing.
   */
  const wider = (entry: AccessEntry) => {
    if (entry.principalType !== "user" || access.isPending || members.isPending) return undefined
    const workspaceRole = members.data?.find((member) => member.userId === entry.principalId)?.role
    const teams = teamGrants()
    const through = (access.data ?? [])
      .filter((grant) =>
        grant.principalType === "role"
          ? grant.principalId === workspaceRole
          : grant.principalType === "team" &&
            teamMembers[teams.indexOf(grant)]?.data?.some(
              (member) => member.userId === entry.principalId,
            ) === true,
      )
      .toSorted((a, b) => RANK[b.role] - RANK[a.role])[0]
    return through !== undefined && RANK[through.role] > RANK[entry.role] ? through : undefined
  }
  const roleLabel = (value: ResourceRole) =>
    roleOptions().find((option) => option.value === value)?.label ?? value
  const refresh = () => queryClient.invalidateQueries({ queryKey: keys.access(project().id) })
  const grant = (principal: string, next: ResourceRole, success: string) => {
    const [principalType, principalId] = principal.split(":") as ["user" | "team" | "role", string]
    return applyChange(
      () =>
        callApi((api) =>
          api.projects.grant({
            params: { projectId: project().id },
            payload: { principalType, principalId, role: next },
          }),
        ).then(refresh),
      success,
    )
  }
  const candidates = () => {
    const present = new Set(
      (access.data ?? []).map((entry) => `${entry.principalType}:${entry.principalId}`),
    )
    return [
      ...(members.data ?? [])
        .filter((member) => member.deactivatedAt === null)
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
    ].filter((option) => !present.has(option.value))
  }

  return (
    <SettingsSection
      title={t`People and teams`}
      description={t`Who is in the project and what they may do. Changes apply at once.`}
    >
      <div class="flex flex-wrap items-end gap-2 px-4 py-3">
        <Combobox
          label={t`Add a person or team`}
          placeholder={t`Find a person or team`}
          // A line of its own on a phone, where Role and Add leave it no room.
          class="min-w-0 basis-full sm:max-w-72 sm:flex-1 sm:basis-0"
          value={who()}
          options={candidates()}
          onChange={setWho}
        />
        <Select
          label={t`Role`}
          class="w-36"
          value={role()}
          options={roleOptions()}
          onChange={(value) => setRole(value as ResourceRole)}
        />
        <Button
          icon={Plus}
          disabled={who() === undefined}
          onClick={() => {
            const principal = who()
            if (principal === undefined) return
            const name = candidates().find((option) => option.value === principal)?.label ?? ""
            void grant(principal, role(), t`Added to the project`).then((added) => {
              setWho(undefined)
              // The new row takes the focus: the Add button is disabled again, the focus would
              // fall to the page.
              if (added) focusInRow(t`People and teams`, name)
            })
          }}
        >
          {t`Add`}
        </Button>
      </div>
      <DataTable
        label={t`People and teams`}
        rows={access.isPending ? undefined : (access.data ?? [])}
        rowId={(entry) => `${entry.principalType}:${entry.principalId}`}
        rowLabel={principalLabel}
        phone="stack"
        columns={[
          {
            id: "who",
            header: t`Name`,
            cell: (entry) => (
              <span class="flex min-w-0 flex-col">
                <span dir="auto">
                  {principalLabel(entry)}
                  <Show when={entry.principalType !== "user"}>
                    {/* Heard apart from the name: "Engineering, Team", not "EngineeringTeam". */}
                    <span class="sr-only">, </span>
                    <span class="ms-2 text-sm text-fg-subtle">
                      {entry.principalType === "team" ? t`Team` : t`Workspace role`}
                    </span>
                  </Show>
                </span>
                <Show when={wider(entry)}>
                  {(through) => (
                    <span class="text-sm text-fg-subtle">
                      {through().principalType === "team"
                        ? t`${roleLabel(through().role)} through the team ${principalLabel(through())}: this role adds nothing`
                        : t`${roleLabel(through().role)} through the workspace role ${principalLabel(through())}: this role adds nothing`}
                    </span>
                  )}
                </Show>
              </span>
            ),
          },
          {
            id: "role",
            header: t`Role`,
            width: "w-40",
            cell: (entry) => (
              <Select
                label={t`Role of ${principalLabel(entry)}`}
                hideLabel
                size="sm"
                value={entry.role}
                options={roleOptions()}
                onChange={(value) =>
                  void grant(
                    `${entry.principalType}:${entry.principalId}`,
                    value as ResourceRole,
                    t`Role changed`,
                  )
                }
              />
            ),
          },
        ]}
        rowMenu={(entry) => [
          {
            label: t`Remove from project`,
            danger: true,
            onSelect: () =>
              void applyChange(
                () =>
                  callApi((api) =>
                    api.projects.revoke({
                      params: { projectId: project().id },
                      payload: {
                        principalType: entry.principalType,
                        principalId: entry.principalId,
                      },
                    }),
                  ).then(refresh),
                t`Removed from the project`,
              ),
          },
        ]}
      />
    </SettingsSection>
  )
}

const ColumnsSection = () => {
  const project = useProject()
  const queryClient = useQueryClient()
  const boards = useQuery(() => boardsQuery(project().id))
  const [removing, setRemoving] = createSignal<BoardColumn | null>(null)
  const [chosen, setChosen] = createSignal<string>()
  const board = () =>
    boards.data?.find((entry) => entry.id === (chosen() ?? project().defaultBoardId)) ??
    boards.data?.[0]
  const columns = () => board()?.columns ?? []
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: keys.boards(project().id) }),
      ...(board() === undefined
        ? []
        : [queryClient.invalidateQueries({ queryKey: keys.board(board()!.id) })]),
    ])
  const move = (column: BoardColumn, by: -1 | 1) => {
    const all = columns()
    const index = all.findIndex((other) => other.id === column.id)
    // Moving up puts it after the column two before; moving down, after the next one.
    const after = by === -1 ? (all[index - 2]?.id ?? null) : (all[index + 1]?.id ?? null)
    const position = index + by + 1
    void applyChange(
      () =>
        callApi((api) =>
          api.boards.moveColumn({
            params: { columnId: column.id },
            payload: { afterColumnId: after },
          }),
        ).then(refresh),
      t`${column.name} moved to position ${position} of ${all.length}`,
    ).then((moved) => {
      if (!moved) return
      // On the moved column's same button, or on its other one at the edge.
      holdFocus(() => {
        const row = document.querySelector<HTMLElement>(`[data-column-id="${column.id}"]`)
        const buttons = [...(row?.querySelectorAll<HTMLButtonElement>("[data-move]") ?? [])]
        const same = buttons.find((button) => button.dataset["move"] === String(by))
        return same?.disabled === false ? same : buttons.find((button) => !button.disabled)
      })
    })
  }
  const change = (column: BoardColumn, payload: { name?: string; category?: ColumnCategory }) =>
    void applyChange(
      () =>
        callApi((api) =>
          api.boards.updateColumn({ params: { columnId: column.id }, payload }),
        ).then(refresh),
      t`Column saved`,
    )

  return (
    <SettingsSection
      title={t`Columns`}
      description={t`The board's columns, left to right. The kind says whether a task in it is open or done.`}
      action={
        <Button
          size="sm"
          icon={Plus}
          disabled={board() === undefined}
          onClick={() => {
            const target = board()
            if (target !== undefined)
              void applyChange(
                () =>
                  callApi((api) =>
                    api.boards.createColumn({
                      params: { boardId: target.id },
                      payload: { name: t`New column`, category: "todo" },
                    }),
                  ).then(refresh),
                t`Column added`,
              )
          }}
        >
          {t`Add column`}
        </Button>
      }
    >
      <BoardPicker boards={boards.data ?? []} value={board()?.id} onChange={setChosen} />
      <EachById each={columns()}>
        {(column, index) => (
          <div data-column-id={column().id} class="flex flex-wrap items-center gap-2 px-4 py-2">
            <Input
              aria-label={t`Name of column ${index() + 1} (${column().name})`}
              class="min-w-0 flex-1 sm:max-w-64"
              value={column().name}
              maxLength={120}
              onChange={(event) => {
                const next = event.currentTarget.value.trim()
                if (next !== "" && next !== column().name) change(column(), { name: next })
              }}
            />
            <Select
              label={t`Kind of ${column().name}`}
              hideLabel
              class="w-40"
              value={column().category}
              options={categoryOptions()}
              onChange={(value) => change(column(), { category: value as ColumnCategory })}
            />
            <span class="ms-auto flex items-center gap-1">
              <IconButton
                icon={ArrowUp}
                label={t`Move ${column().name} left`}
                data-move="-1"
                disabled={index() === 0}
                onClick={() => move(column(), -1)}
              />
              <IconButton
                icon={ArrowDown}
                label={t`Move ${column().name} right`}
                data-move="1"
                disabled={index() === columns().length - 1}
                onClick={() => move(column(), 1)}
              />
              <IconButton
                icon={Trash}
                label={t`Delete ${column().name}`}
                disabled={columns().length === 1}
                onClick={() => setRemoving(column())}
              />
            </span>
          </div>
        )}
      </EachById>
      <ConfirmDialog
        open={removing() !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null)
        }}
        title={t`Delete the column ${removing()?.name ?? ""}?`}
        description={t`Its tasks move to the first other column. The tasks themselves stay.`}
        confirmLabel={t`Delete column`}
        danger
        onConfirm={async () => {
          const column = removing()
          if (column !== null) {
            const target = columns().find((other) => other.id !== column.id)
            await applyChange(
              () =>
                callApi((api) =>
                  api.boards.deleteColumn({
                    params: { columnId: column.id },
                    payload: { moveTasksTo: target?.id ?? null },
                  }),
                ).then(refresh),
              t`Column deleted`,
            )
          }
          setRemoving(null)
        }}
      />
    </SettingsSection>
  )
}

/**
 * New labels take the next colour of these that no label has yet, so two new ones never look
 * alike; past them, they go round again. Each is readable as a swatch in both themes. Data the
 * server stores with the label (`#rrggbb`), not styles: the tokens do not apply to them.
 */
const LABEL_COLOURS = [
  0x2563eb, 0x16a34a, 0xd97706, 0xdc2626, 0x9333ea, 0x0891b2, 0xdb2777, 0x65a30d, 0x4b5563,
].map((rgb) => `#${rgb.toString(16).padStart(6, "0")}`)

/** A label's change, and how it went: a taken name is said as such, not as a conflict. */
const labelChange = async (request: () => Promise<unknown>, success: string) => {
  try {
    await request()
    toast({ title: success, tone: "success" })
    return true
  } catch (error) {
    toast({
      tone: "error",
      title: errorKind(error) === "conflict" ? t`A label with that name exists.` : refusal(error),
    })
    return false
  }
}

const LabelsSection = () => {
  const project = useProject()
  const queryClient = useQueryClient()
  const labels = useQuery(() => labelsQuery(project().id))
  const [removing, setRemoving] = createSignal<Label | null>(null)
  const refresh = () => queryClient.invalidateQueries({ queryKey: keys.labels(project().id) })
  const change = (label: Label, payload: { name?: string; color?: string }) =>
    void labelChange(
      () =>
        callApi((api) =>
          api.boards.updateLabel({ params: { labelId: label.id }, payload: payload as never }),
        ).then(refresh),
      t`Label saved`,
    )
  /** "New label", or "New label 2", 3…: the first name no label has. */
  const freeName = () => {
    const taken = new Set((labels.data ?? []).map((label) => label.name.toLowerCase()))
    const base = t`New label`
    let name = base
    for (let count = 2; taken.has(name.toLowerCase()); count++) name = `${base} ${count}`
    return name
  }
  const nextColour = () => {
    const used = new Set((labels.data ?? []).map((label) => label.color.toLowerCase()))
    return (
      LABEL_COLOURS.find((colour) => !used.has(colour)) ??
      LABEL_COLOURS[(labels.data?.length ?? 0) % LABEL_COLOURS.length]!
    )
  }
  const add = () => {
    const name = freeName()
    void labelChange(
      () =>
        callApi((api) =>
          api.boards.createLabel({
            params: { projectId: project().id },
            payload: { name, color: nextColour() as never },
          }),
        ).then(refresh),
      t`Label added`,
    ).then((added) => {
      if (!added) return
      // Its name takes the focus, chosen, ready to be typed over.
      holdFocus(
        () =>
          [...document.querySelectorAll<HTMLInputElement>("input[data-label-name]")].find(
            (input) => input.value === name,
          ),
        (field) => (field as HTMLInputElement).select(),
      )
    })
  }

  return (
    <SettingsSection
      title={t`Labels`}
      description={t`Coloured labels the project's tasks can carry, apart from #tags. Renaming one renames it on every task.`}
      action={
        <Button size="sm" icon={Plus} disabled={labels.isPending} onClick={add}>
          {t`Add label`}
        </Button>
      }
    >
      <EachById
        each={labels.data}
        fallback={<p class="px-4 py-3 text-sm text-fg-subtle">{t`No labels yet.`}</p>}
      >
        {(label) => (
          <div class="flex items-center gap-2 px-4 py-2">
            <input
              type="color"
              aria-label={t`Colour of ${label().name}`}
              class="h-9 w-11 shrink-0 cursor-pointer rounded-md ring-1 ring-line"
              value={label().color}
              onChange={(event) => change(label(), { color: event.currentTarget.value })}
            />
            <Input
              aria-label={t`Name of the label ${label().name}`}
              data-label-name=""
              class="min-w-0 flex-1 sm:max-w-64"
              value={label().name}
              maxLength={120}
              onChange={(event) => {
                const next = event.currentTarget.value.trim()
                if (next !== "" && next !== label().name) change(label(), { name: next })
              }}
            />
            <IconButton
              class="ms-auto"
              icon={Trash}
              label={t`Delete ${label().name}`}
              onClick={() => setRemoving(label())}
            />
          </div>
        )}
      </EachById>
      <ConfirmDialog
        open={removing() !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null)
        }}
        title={t`Delete the label ${removing()?.name ?? ""}?`}
        description={t`It comes off every task that has it.`}
        confirmLabel={t`Delete label`}
        danger
        onConfirm={async () => {
          const label = removing()
          if (label !== null)
            await applyChange(
              () =>
                callApi((api) => api.boards.deleteLabel({ params: { labelId: label.id } })).then(
                  refresh,
                ),
              t`Label deleted`,
            )
          setRemoving(null)
        }}
      />
    </SettingsSection>
  )
}
