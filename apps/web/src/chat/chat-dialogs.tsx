/**
 * Chat's dialogs: a new channel, browsing and joining channels, a new direct or group
 * conversation, and a task made from a message.
 */
import { slugPartAtWord } from "@audit/domain/projects/slug"
import type { ChannelSummary, Message } from "@audit/domain/chat/schema"
import type { BoardId, MessageId, ProjectId, UserId } from "@audit/domain/ids"
import { Button } from "@audit/kit/button"
import { Dialog } from "@audit/kit/dialog"
import { EmptyState } from "@audit/kit/empty"
import { Field, Input, SearchField } from "@audit/kit/field"
import { RadioGroup } from "@audit/kit/choice"
import { Combobox, MultiSelect } from "@audit/kit/select"
import { callApi } from "@audit/web-core/api"
import { announce } from "@audit/web-core/announce"
import { browseQuery, chatKeys } from "@audit/web-core/chat/queries"
import { channelHref } from "@audit/web-core/entity-links"
import { refusal } from "@audit/web-core/actions/run"
import { boardsQuery, membersQuery, projectsQuery } from "@audit/web-core/queries"
import { toast } from "@audit/web-core/toast"
import { t } from "@lingui/core/macro"
import { type QueryClient, useQuery, useQueryClient } from "@tanstack/solid-query"
import { useNavigate } from "@tanstack/solid-router"
import Compass from "lucide-solid/icons/compass"
import FolderKanban from "lucide-solid/icons/folder-kanban"
import Hash from "lucide-solid/icons/hash"
import Lock from "lucide-solid/icons/lock"
import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js"

const refresh = (queryClient: QueryClient) =>
  Promise.all([
    queryClient.invalidateQueries({ queryKey: chatKeys.channels }),
    queryClient.invalidateQueries({ queryKey: chatKeys.browse }),
  ])

/**
 * Names are lowercase words joined by dashes, as people type them into links (`#design-review`),
 * made as the server makes them: letters of every script, Latin ones without accents.
 */
const channelName = slugPartAtWord

export const NewChannelDialog = (props: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) => {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [name, setName] = createSignal("")
  const [topic, setTopic] = createSignal("")
  const [kind, setKind] = createSignal<"public" | "private">("public")
  const [error, setError] = createSignal<string>()
  const [busy, setBusy] = createSignal(false)
  const submit = async (event: SubmitEvent) => {
    event.preventDefault()
    const cleaned = channelName(name())
    if (cleaned === "") {
      setError(t`Give the channel a name.`)
      return
    }
    setBusy(true)
    try {
      const created = await callApi((api) =>
        api.chat.createChannel({
          payload: {
            name: cleaned,
            kind: kind(),
            ...(topic().trim() === "" ? {} : { topic: topic().trim() }),
          },
        }),
      )
      await refresh(queryClient)
      props.onOpenChange(false)
      setName("")
      setTopic("")
      // Made to be written in: focus goes to its message field, once the editor is drawn.
      const focusComposer = (frames: number) => {
        const field = document.querySelector<HTMLElement>("[data-composer] [contenteditable=true]")
        if (field !== null) field.focus()
        else if (frames > 0) requestAnimationFrame(() => focusComposer(frames - 1))
      }
      void navigate({ href: channelHref(created.id) }).then(() => focusComposer(60))
    } catch (caught) {
      setError(refusal(caught))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={t`New channel`}
      description={t`Channels are where a team talks about one subject.`}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={() => props.onOpenChange(false)}>
            {t`Cancel`}
          </Button>
          <Button variant="primary" type="submit" form="new-channel" loading={busy()}>
            {t`Create channel`}
          </Button>
        </>
      }
    >
      <form id="new-channel" class="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
        <Field
          label={t`Name`}
          error={error()}
          help={t`Lowercase, without spaces: ${channelName(name()) || "design-review"}`}
        >
          <Input
            value={name()}
            icon={Hash}
            placeholder={t`design-review`}
            onInput={(event) => {
              setName(event.currentTarget.value)
              setError(undefined)
            }}
            // oxlint-disable-next-line jsx-a11y/no-autofocus
            autofocus
          />
        </Field>
        <Field label={t`Topic`} hint={t`optional`}>
          <Input value={topic()} onInput={(event) => setTopic(event.currentTarget.value)} />
        </Field>
        <RadioGroup
          label={t`Who can find it`}
          value={kind()}
          onChange={(value) => setKind(value as "public" | "private")}
          options={[
            {
              value: "public",
              label: t`Public`,
              description: t`Anyone in the workspace can find and join it.`,
            },
            {
              value: "private",
              label: t`Private`,
              description: t`Only the people added can see it.`,
            },
          ]}
        />
      </form>
    </Dialog>
  )
}

export const BrowseChannelsDialog = (props: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) => {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const browse = useQuery(() => ({ ...browseQuery, enabled: props.open }))
  const [query, setQuery] = createSignal("")
  const shown = createMemo(() => {
    const needle = query().trim().toLocaleLowerCase()
    // Not read while pending: that would take the page under the dialog off the screen.
    return ((browse.isPending ? undefined : browse.data) ?? []).filter(
      (channel) =>
        channel.archivedAt === null &&
        (needle === "" ||
          channel.name.toLocaleLowerCase().includes(needle) ||
          channel.topic.toLocaleLowerCase().includes(needle)),
    )
  })
  const open = (channel: ChannelSummary) => {
    props.onOpenChange(false)
    void navigate({ href: channelHref(channel.id) })
  }
  const join = async (channel: ChannelSummary) => {
    try {
      await callApi((api) => api.chat.joinChannel({ params: { channelId: channel.id } }))
      await refresh(queryClient)
      announce(t`You joined #${channel.name}`)
      open(channel)
    } catch (caught) {
      toast({ tone: "error", title: refusal(caught) })
    }
  }
  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={t`Browse channels`}
      size="md"
    >
      <div class="flex flex-col gap-3">
        <SearchField
          value={query()}
          onValueChange={setQuery}
          placeholder={t`Find a channel`}
          aria-label={t`Find a channel`}
        />
        <Show
          when={shown().length > 0}
          fallback={
            <EmptyState
              size="sm"
              icon={Compass}
              title={browse.isPending ? t`Loading channels…` : t`No channels to join`}
            />
          }
        >
          <ul class="flex flex-col">
            <For each={shown()}>
              {(channel) => (
                <li class="flex min-h-12 items-center gap-3 border-b border-hairline py-2 last:border-b-0">
                  <span class="text-fg-subtle" aria-hidden="true">
                    {channel.kind === "private" ? (
                      <Lock size={16} />
                    ) : channel.projectId !== null ? (
                      <FolderKanban size={16} />
                    ) : (
                      <Hash size={16} />
                    )}
                  </span>
                  <span class="flex min-w-0 flex-1 flex-col">
                    <span class="truncate text-base font-medium text-fg-strong">
                      {channel.name}
                    </span>
                    <Show when={channel.topic !== ""}>
                      <span class="truncate text-sm text-fg-subtle">{channel.topic}</span>
                    </Show>
                  </span>
                  <Show
                    when={channel.isMember}
                    fallback={
                      <Button
                        size="sm"
                        onClick={() => void join(channel)}
                        aria-label={t`Join #${channel.name}`}
                      >
                        {t`Join`}
                      </Button>
                    }
                  >
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => open(channel)}
                      aria-label={t`Open #${channel.name}`}
                    >
                      {t`Open`}
                    </Button>
                  </Show>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </div>
    </Dialog>
  )
}

export const NewMessageDialog = (props: {
  open: boolean
  onOpenChange: (open: boolean) => void
  meId: string
}) => {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const members = useQuery(() => ({ ...membersQuery, enabled: props.open }))
  const [people, setPeople] = createSignal<Array<string>>([])
  const [busy, setBusy] = createSignal(false)
  const options = () =>
    ((members.isPending ? undefined : members.data) ?? [])
      .filter((member) => member.userId !== props.meId && member.deactivatedAt === null)
      .map((member) => ({
        value: member.userId,
        label: member.displayName,
        description: member.email,
        person: { name: member.displayName },
      }))
  const start = async (event: SubmitEvent) => {
    event.preventDefault()
    if (people().length === 0) return
    setBusy(true)
    try {
      const channel = await callApi((api) =>
        api.chat.openDm({ payload: { userIds: people() as Array<UserId> } }),
      )
      await queryClient.invalidateQueries({ queryKey: chatKeys.channels })
      props.onOpenChange(false)
      setPeople([])
      void navigate({ href: channelHref(channel.id) })
    } catch (caught) {
      toast({ tone: "error", title: refusal(caught) })
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={t`New message`}
      description={t`One person starts a direct conversation; several start a group.`}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={() => props.onOpenChange(false)}>
            {t`Cancel`}
          </Button>
          <Button
            variant="primary"
            type="submit"
            form="new-message"
            loading={busy()}
            disabled={people().length === 0}
          >
            {t`Start conversation`}
          </Button>
        </>
      }
    >
      <form id="new-message" onSubmit={(event) => void start(event)}>
        <MultiSelect
          label={t`People`}
          options={options()}
          value={people()}
          onChange={setPeople}
          placeholder={t`Type a name`}
        />
      </form>
    </Dialog>
  )
}

/** "Create task" on a message: the project and board it goes to, and its title. */
export const TaskFromMessageDialog = (props: {
  message: Message | undefined
  /** The channel's project, chosen first with its first board. */
  projectId: ProjectId | null
  onClose: () => void
}) => {
  const navigate = useNavigate()
  const projects = useQuery(() => ({ ...projectsQuery, enabled: props.message !== undefined }))
  const [projectId, setProjectId] = createSignal<string>()
  const [boardId, setBoardId] = createSignal<string>()
  const [title, setTitle] = createSignal("")
  const [busy, setBusy] = createSignal(false)
  const boards = useQuery(() => ({
    ...boardsQuery((projectId() ?? "") as ProjectId),
    enabled: projectId() !== undefined,
  }))
  const offered = () =>
    ((projects.isPending ? undefined : projects.data) ?? []).filter(
      (entry) => entry.name !== null && entry.status === "active",
    )
  // Each opening starts from the channel's project, when the person may add to it.
  createEffect(
    on(
      () => props.message,
      (message) => {
        setBoardId(undefined)
        setTitle("")
        setProjectId(undefined)
        if (message !== undefined && props.projectId !== null) setProjectId(props.projectId)
      },
    ),
  )
  // A project with its boards in and none chosen: its first board.
  createEffect(() => {
    const first = boards.isSuccess ? boards.data[0] : undefined
    if (boardId() === undefined && first !== undefined) setBoardId(first.id)
  })
  // The channel's project is not one the person may pick (archived, out of reach): no choice made.
  createEffect(() => {
    const chosen = projectId()
    if (chosen === undefined || projects.isPending) return
    if (!offered().some((entry) => entry.id === chosen)) setProjectId(undefined)
  })
  const submit = async (event: SubmitEvent) => {
    event.preventDefault()
    const message = props.message
    const board = boardId()
    if (message === undefined || board === undefined) return
    setBusy(true)
    try {
      const created = await callApi((api) =>
        api.chat.messageToTask({
          params: { messageId: message.id as MessageId },
          payload: {
            boardId: board as BoardId,
            ...(title().trim() === "" ? {} : { title: title().trim() }),
          },
        }),
      )
      props.onClose()
      const taskId = created.taskId
      toast({
        tone: "success",
        title: t`Task created`,
        ...(taskId === undefined
          ? {}
          : { action: { label: t`Open`, onClick: () => void navigate({ href: `/t/${taskId}` }) } }),
      })
    } catch (caught) {
      toast({ tone: "error", title: refusal(caught) })
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      open={props.message !== undefined}
      onOpenChange={(open) => {
        if (!open) props.onClose()
      }}
      title={t`Create task from message`}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={props.onClose}>
            {t`Cancel`}
          </Button>
          <Button
            variant="primary"
            type="submit"
            form="message-task"
            loading={busy()}
            disabled={boardId() === undefined}
          >
            {t`Create task`}
          </Button>
        </>
      }
    >
      <form id="message-task" class="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
        <Combobox
          label={t`Project`}
          placeholder={t`Choose a project`}
          options={offered().map((entry) => ({ value: entry.id, label: entry.name ?? "" }))}
          value={projectId()}
          onChange={(value) => {
            setProjectId(value)
            setBoardId(undefined)
          }}
        />
        <Combobox
          label={t`Board`}
          placeholder={t`Choose a board`}
          disabled={projectId() === undefined}
          options={((boards.isPending ? undefined : boards.data) ?? []).map((board) => ({
            value: board.id,
            label: board.name,
          }))}
          value={boardId()}
          onChange={setBoardId}
        />
        <Field
          label={t`Title`}
          hint={t`optional`}
          help={t`Without one, the message's first line is the title.`}
        >
          <Input value={title()} onInput={(event) => setTitle(event.currentTarget.value)} />
        </Field>
      </form>
    </Dialog>
  )
}
