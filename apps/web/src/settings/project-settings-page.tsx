import type { UserId } from "@audit/domain/ids"
import type { BoardColumn, ColumnCategory, Label } from "@audit/domain/projects/schema"
import type { ResourceRole } from "@audit/domain/roles"
import { slugify } from "@audit/domain/projects/slug"
import { Button, IconButton } from "@audit/kit/button"
import { RadioGroup } from "@audit/kit/choice"
import { ConfirmDialog, TypedConfirmDialog } from "@audit/kit/dialog"
import { Input } from "@audit/kit/field"
import { Combobox, Select } from "@audit/kit/select"
import { SettingsRow, SettingsSection } from "@audit/kit/settings"
import { DataTable } from "@audit/kit/table"
import { callApi } from "@audit/web-core/api"
import { enabledComponentsQuery } from "@audit/web-core/extensions/enabled"
import {
  boardsQuery,
  keys,
  labelsQuery,
  membersQuery,
  projectAccessQuery,
  sessionQuery,
  teamsQuery,
} from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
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
import { Allowed, applyChange, SettingsScreen, usePending } from "./frame.tsx"
import { BoardPicker, BoardsSection, roleOptions } from "./project-boards.tsx"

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
            footer={
              <Button type="submit" variant="primary" disabled={!renamed()} loading={pending()}>
                {t`Rename`}
              </Button>
            }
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
              <Input
                id={nameId}
                class="sm:w-72"
                required
                maxLength={120}
                value={typed()}
                onInput={(event) => setName(event.currentTarget.value)}
              />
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
                update(
                  { leadUserId: value === NO_LEAD ? null : (value as UserId) },
                  t`Lead changed`,
                )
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
            await applyChange(
              () =>
                callApi((api) =>
                  api.projects.archive({ params: { projectId: project().id } }),
                ).then(refresh),
              t`Project archived`,
            )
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

const PeopleSection = () => {
  const project = useProject()
  const queryClient = useQueryClient()
  const access = useQuery(() => projectAccessQuery(project().id))
  const members = useQuery(() => membersQuery)
  const teams = useQuery(() => teamsQuery)
  const [who, setWho] = createSignal<string>()
  const [role, setRole] = createSignal<ResourceRole>("editor")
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
          class="min-w-0 flex-1 sm:max-w-72"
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
            if (principal !== undefined)
              void grant(principal, role(), t`Added to the project`).then(() => setWho(undefined))
          }}
        >
          {t`Add`}
        </Button>
      </div>
      <DataTable
        label={t`People and teams`}
        rows={access.isPending ? undefined : (access.data ?? [])}
        rowId={(entry) => `${entry.principalType}:${entry.principalId}`}
        rowLabel={(entry) => entry.principalName}
        phone="stack"
        columns={[
          {
            id: "who",
            header: t`Name`,
            cell: (entry) => (
              <span dir="auto">
                {entry.principalName}
                <Show when={entry.principalType !== "user"}>
                  <span class="ms-2 text-sm text-fg-subtle">
                    {entry.principalType === "team" ? t`Team` : t`Workspace role`}
                  </span>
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
                label={t`Role of ${entry.principalName}`}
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
    const list = columns()
    const index = list.indexOf(column)
    // Moving up puts it after the column two before; moving down, after the next one.
    const after = by === -1 ? (list[index - 2]?.id ?? null) : (list[index + 1]?.id ?? null)
    void applyChange(
      () =>
        callApi((api) =>
          api.boards.moveColumn({
            params: { columnId: column.id },
            payload: { afterColumnId: after },
          }),
        ).then(refresh),
      t`Column moved`,
    )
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
      <For each={columns()}>
        {(column, index) => (
          <div class="flex flex-wrap items-center gap-2 px-4 py-2">
            <Input
              aria-label={t`Column name`}
              class="min-w-0 flex-1 sm:max-w-64"
              value={column.name}
              maxLength={120}
              onChange={(event) => {
                const next = event.currentTarget.value.trim()
                if (next !== "" && next !== column.name) change(column, { name: next })
              }}
            />
            <Select
              label={t`Kind of ${column.name}`}
              hideLabel
              class="w-40"
              value={column.category}
              options={categoryOptions()}
              onChange={(value) => change(column, { category: value as ColumnCategory })}
            />
            <span class="ms-auto flex items-center gap-1">
              <IconButton
                icon={ArrowUp}
                label={t`Move ${column.name} left`}
                disabled={index() === 0}
                onClick={() => move(column, -1)}
              />
              <IconButton
                icon={ArrowDown}
                label={t`Move ${column.name} right`}
                disabled={index() === columns().length - 1}
                onClick={() => move(column, 1)}
              />
              <IconButton
                icon={Trash}
                label={t`Delete ${column.name}`}
                disabled={columns().length === 1}
                onClick={() => setRemoving(column)}
              />
            </span>
          </div>
        )}
      </For>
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

const LabelsSection = () => {
  const project = useProject()
  const queryClient = useQueryClient()
  const labels = useQuery(() => labelsQuery(project().id))
  // A new label starts in the workspace accent; its colour is changed right in its row.
  const session = useQuery(() => sessionQuery)
  const [removing, setRemoving] = createSignal<Label | null>(null)
  const refresh = () => queryClient.invalidateQueries({ queryKey: keys.labels(project().id) })
  const change = (label: Label, payload: { name?: string; color?: string }) =>
    void applyChange(
      () =>
        callApi((api) =>
          api.boards.updateLabel({ params: { labelId: label.id }, payload: payload as never }),
        ).then(refresh),
      t`Label saved`,
    )

  return (
    <SettingsSection
      title={t`Labels`}
      description={t`Coloured labels the project's tasks can carry, apart from #tags. Renaming one renames it on every task.`}
      action={
        <Button
          icon={Plus}
          onClick={() =>
            void applyChange(
              () =>
                callApi((api) =>
                  api.boards.createLabel({
                    params: { projectId: project().id },
                    payload: {
                      name: t`New label`,
                      color: (session.data?.workspace.accentColor ?? "") as never,
                    },
                  }),
                ).then(refresh),
              t`Label added`,
            )
          }
        >
          {t`Add label`}
        </Button>
      }
    >
      <For
        each={labels.data}
        fallback={<p class="px-4 py-3 text-sm text-fg-subtle">{t`No labels yet.`}</p>}
      >
        {(label) => (
          <div class="flex items-center gap-2 px-4 py-2">
            <input
              type="color"
              aria-label={t`Colour of ${label.name}`}
              class="h-9 w-11 shrink-0 cursor-pointer rounded-md ring-1 ring-line"
              value={label.color}
              onChange={(event) => change(label, { color: event.currentTarget.value })}
            />
            <Input
              aria-label={t`Label name`}
              class="min-w-0 flex-1 sm:max-w-64"
              value={label.name}
              maxLength={120}
              onChange={(event) => {
                const next = event.currentTarget.value.trim()
                if (next !== "" && next !== label.name) change(label, { name: next })
              }}
            />
            <IconButton
              class="ms-auto"
              icon={Trash}
              label={t`Delete ${label.name}`}
              onClick={() => setRemoving(label)}
            />
          </div>
        )}
      </For>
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
