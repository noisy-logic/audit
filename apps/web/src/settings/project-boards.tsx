import type { Board } from "@audit/domain/projects/schema"
import type { ResourceRole } from "@audit/domain/roles"
import { Badge } from "@audit/kit/badge"
import { Button } from "@audit/kit/button"
import { Switch } from "@audit/kit/choice"
import { ConfirmDialog, Dialog } from "@audit/kit/dialog"
import { Input } from "@audit/kit/field"
import { Combobox, Select } from "@audit/kit/select"
import { SettingsSection } from "@audit/kit/settings"
import { DataTable } from "@audit/kit/table"
import { holds } from "@audit/web-core/admin"
import { callApi } from "@audit/web-core/api"
import { invalidateBoards, invalidateProject } from "@audit/web-core/projects/invalidate"
import { boardsQuery, keys, membersQuery, sessionQuery, teamsQuery } from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import Plus from "lucide-solid/icons/plus"
import { createSignal, createUniqueId, For, Show } from "solid-js"
import { useProject } from "../projects/project-context.tsx"
import { applyChange } from "./frame.tsx"

/** The roles a person or team may get on a board, weakest first. */
export const roleOptions = (): ReadonlyArray<{
  value: ResourceRole
  label: string
}> => [
  { value: "viewer", label: t`Viewer` },
  { value: "commenter", label: t`Commenter` },
  { value: "editor", label: t`Editor` },
  { value: "manager", label: t`Manager` },
]

/**
 * After a change draws a table again: the focus goes to the first control of the row that names
 * `name` (the one just added) in the table labelled `table`, once it is drawn and once a closing
 * dialog has given its focus back. A table is named by its caption; stacked on a phone it is a
 * list named by its label.
 */
export const focusInRow = (table: string, name: string) => {
  let tries = 30
  const attempt = () => {
    const container = [...document.querySelectorAll<HTMLElement>("table, ul")].find(
      (candidate) =>
        (candidate instanceof HTMLTableElement
          ? candidate.caption?.textContent
          : candidate.getAttribute("aria-label")) === table,
    )
    const row = [...(container?.querySelectorAll<HTMLElement>("tr, li") ?? [])].find(
      (candidate) => candidate.textContent?.includes(name) === true,
    )
    const control = row?.querySelector<HTMLElement>(
      "button:not([disabled]), input:not([disabled]), [role=switch]",
    )
    if (control !== null && control !== undefined) control.focus()
    else if (tries-- > 0) requestAnimationFrame(attempt)
  }
  requestAnimationFrame(() => requestAnimationFrame(attempt))
}

/** The name of a new or renamed board, with its own Save. */
const NameDialog = (props: {
  title: string
  confirmLabel: string
  initial: string
  onClose: () => void
  onSave: (name: string) => Promise<boolean>
}) => {
  const id = createUniqueId()
  const [name, setName] = createSignal(props.initial)
  const [saving, setSaving] = createSignal(false)
  const submit = async (event: SubmitEvent) => {
    event.preventDefault()
    setSaving(true)
    const saved = await props.onSave(name().trim())
    setSaving(false)
    if (saved) props.onClose()
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose()
      }}
      title={props.title}
      size="sm"
    >
      <form class="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
        <div class="flex flex-col gap-1.5">
          <label for={id} class="text-sm font-medium text-fg-strong">
            {t`Board name`}
          </label>
          <Input
            id={id}
            required
            maxLength={120}
            value={name()}
            onInput={(event) => setName(event.currentTarget.value)}
          />
        </div>
        <div class="flex justify-end gap-2">
          <Button type="button" onClick={props.onClose}>
            {t`Cancel`}
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={saving()}
            disabled={name().trim() === "" || name().trim() === props.initial}
          >
            {props.confirmLabel}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

/**
 * Who may see a restricted board: the project's managers always; others once given access here.
 * Owners and admins also see who has it, as the access review lists them.
 */
const BoardAccessDialog = (props: { board: Board; onClose: () => void }) => {
  const queryClient = useQueryClient()
  const session = useQuery(() => ({ ...sessionQuery, enabled: false }))
  const members = useQuery(() => membersQuery)
  const teams = useQuery(() => teamsQuery)
  const reviewer = () => holds(session.data ?? undefined, "access.override")
  const review = useQuery(() => ({
    queryKey: keys.adminAccessItem(props.board.id),
    queryFn: () =>
      callApi((api) => api.admin.accessItem({ params: { entityId: props.board.id as never } })),
    enabled: reviewer(),
  }))
  const [who, setWho] = createSignal<string>()
  const [role, setRole] = createSignal<ResourceRole>("editor")
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: keys.adminAccessItem(props.board.id),
    })
  // The board's own grants to people and teams; inherited ones come from the project's settings.
  const grants = () =>
    (review.data?.grants ?? []).flatMap((grant) =>
      grant.source === "direct" && grant.principalType !== "role" && grant.principalId !== null
        ? [
            {
              principalType: grant.principalType,
              principalId: grant.principalId,
              role: grant.role,
            },
          ]
        : [],
    )
  const candidates = () => {
    const present = new Set(grants().map((grant) => `${grant.principalType}:${grant.principalId}`))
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
  const nameOf = (type: string, id: string) =>
    type === "team"
      ? (teams.data?.find((team) => team.id === id)?.name ?? id)
      : (members.data?.find((member) => member.userId === id)?.displayName ?? id)
  const add = () => {
    const principal = who()
    if (principal === undefined) return
    const [principalType, principalId] = principal.split(":") as ["user" | "team", string]
    void applyChange(
      () =>
        callApi((api) =>
          api.boards.grant({
            params: { boardId: props.board.id },
            payload: { principalType, principalId, role: role() },
          }),
        ).then(refresh),
      t`Access given`,
    ).then((given) => {
      if (given) setWho(undefined)
    })
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose()
      }}
      title={t`Who may see ${props.board.name}`}
      description={t`The project's managers always see a restricted board. Add the people and teams who may see it too.`}
      size="md"
    >
      <div class="flex flex-col gap-4">
        <div class="flex flex-wrap items-end gap-2">
          <Combobox
            label={t`Add a person or team`}
            class="min-w-0 flex-1"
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
          <Button icon={Plus} disabled={who() === undefined} onClick={add}>
            {t`Add`}
          </Button>
        </div>
        <Show when={reviewer()}>
          <Show
            when={grants().length > 0}
            fallback={
              <p class="text-sm text-fg-subtle">
                {review.isPending ? t`Loading…` : t`Nobody was given access yet.`}
              </p>
            }
          >
            <ul aria-label={t`People and teams with access`} class="flex flex-col">
              <For each={grants()}>
                {(grant) => (
                  <li class="flex min-h-11 items-center justify-between gap-3 text-sm">
                    <span class="min-w-0 truncate" dir="auto">
                      {nameOf(grant.principalType, grant.principalId)}
                    </span>
                    <span class="flex shrink-0 items-center gap-2">
                      <span class="text-fg-subtle">
                        {roleOptions().find((option) => option.value === grant.role)?.label}
                      </span>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          void applyChange(
                            () =>
                              callApi((api) =>
                                api.boards.revoke({
                                  params: { boardId: props.board.id },
                                  payload: {
                                    principalType: grant.principalType,
                                    principalId: grant.principalId,
                                  },
                                }),
                              ).then(refresh),
                            t`Access removed`,
                          )
                        }
                      >
                        {t`Remove`}
                      </Button>
                    </span>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </Show>
      </div>
    </Dialog>
  )
}

/**
 * The project's boards: the first one opens with the project, the others from the board's
 * switcher. Each can be renamed, restricted to some people, or deleted with its tasks.
 */
export const BoardsSection = () => {
  const project = useProject()
  const queryClient = useQueryClient()
  const boards = useQuery(() => boardsQuery(project().id))
  const [creating, setCreating] = createSignal(false)
  const [renaming, setRenaming] = createSignal<Board>()
  const [removing, setRemoving] = createSignal<Board>()
  const [access, setAccess] = createSignal<Board>()
  /** The board just created, whose row takes the focus once its dialog has closed. */
  let created: string | undefined
  const refresh = (board: Board) => invalidateBoards(queryClient, project().id, board.id)

  const restrict = (board: Board, restricted: boolean) =>
    void applyChange(
      () =>
        callApi((api) =>
          api.boards.setRestricted({
            params: { boardId: board.id },
            payload: { restricted },
          }),
        ).then(() => refresh(board)),
      restricted ? t`Board restricted` : t`Board open to the project`,
    )

  return (
    <SettingsSection
      title={t`Boards`}
      description={t`Tasks live on boards. The first one opens with the project; the board's name switches to the others.`}
      action={
        <Button size="sm" icon={Plus} onClick={() => setCreating(true)}>
          {t`New board`}
        </Button>
      }
    >
      <DataTable
        label={t`Boards`}
        rows={boards.isPending ? undefined : (boards.data ?? [])}
        rowId={(board) => board.id}
        rowLabel={(board) => board.name}
        phone="stack"
        columns={[
          {
            id: "name",
            header: t`Name`,
            cell: (board) => (
              <span class="flex min-w-0 items-center gap-2">
                <span class="truncate" dir="auto">
                  {board.name}
                </span>
                <Show when={board.id === project().defaultBoardId}>
                  <Badge>{t`Opens first`}</Badge>
                </Show>
              </span>
            ),
          },
          {
            id: "restricted",
            header: t`Restricted`,
            width: "w-32",
            phone: "labelled",
            cell: (board) => (
              <Switch
                label={t`Restrict ${board.name}`}
                hideLabel
                checked={board.restricted}
                onChange={(next) => restrict(board, next)}
              />
            ),
          },
        ]}
        rowMenu={(board) => [
          { label: t`Rename`, onSelect: () => setRenaming(board) },
          ...(board.restricted
            ? [{ label: t`Who may see it`, onSelect: () => setAccess(board) }]
            : []),
          { type: "separator" as const },
          {
            label: t`Delete board`,
            danger: true,
            disabled: (boards.data ?? []).length < 2,
            onSelect: () => setRemoving(board),
          },
        ]}
      />
      <Show when={creating()}>
        <NameDialog
          title={t`New board`}
          confirmLabel={t`Create board`}
          initial=""
          onClose={() => {
            setCreating(false)
            const name = created
            created = undefined
            if (name !== undefined) focusInRow(t`Boards`, name)
          }}
          onSave={(name) =>
            applyChange(
              () =>
                callApi((api) =>
                  api.boards.create({
                    params: { projectId: project().id },
                    payload: { name },
                  }),
                ).then(() =>
                  queryClient.invalidateQueries({
                    queryKey: keys.boards(project().id),
                  }),
                ),
              t`Board created`,
            ).then((saved) => {
              if (saved) created = name
              return saved
            })
          }
        />
      </Show>
      <Show when={renaming()}>
        {(board) => (
          <NameDialog
            title={t`Rename ${board().name}`}
            confirmLabel={t`Rename`}
            initial={board().name}
            onClose={() => setRenaming(undefined)}
            onSave={(name) =>
              applyChange(
                () =>
                  callApi((api) =>
                    api.boards.rename({
                      params: { boardId: board().id },
                      payload: { name, version: board().version },
                    }),
                  ).then(() => refresh(board())),
                t`Board renamed`,
              )
            }
          />
        )}
      </Show>
      <Show when={access()}>
        {(board) => <BoardAccessDialog board={board()} onClose={() => setAccess(undefined)} />}
      </Show>
      <ConfirmDialog
        open={removing() !== undefined}
        onOpenChange={(open) => {
          if (!open) setRemoving(undefined)
        }}
        title={t`Delete the board ${removing()?.name ?? ""}?`}
        description={t`Its columns and tasks are deleted with it. An admin can restore them until the retention period ends.`}
        confirmLabel={t`Delete board`}
        danger
        onConfirm={async () => {
          const board = removing()
          if (board !== undefined)
            await applyChange(
              () =>
                callApi((api) => api.boards.delete({ params: { boardId: board.id } })).then(() =>
                  Promise.all([refresh(board), invalidateProject(queryClient, project().id)]),
                ),
              t`Board deleted`,
            )
          setRemoving(undefined)
        }}
      />
    </SettingsSection>
  )
}

/** Which board's columns the Columns section shows, when the project has several. */
export const BoardPicker = (props: {
  boards: ReadonlyArray<Board>
  value: string | undefined
  onChange: (boardId: string) => void
}) => (
  <Show when={props.boards.length > 1}>
    <div class="px-4 pt-3">
      <Select
        label={t`Board`}
        class="sm:w-72"
        value={props.value}
        options={props.boards.map((board) => ({
          value: board.id,
          label: board.name,
        }))}
        onChange={props.onChange}
      />
    </div>
  </Show>
)
