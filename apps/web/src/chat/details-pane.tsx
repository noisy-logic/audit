/**
 * A conversation's details beside it: About (name, topic, notifications, star, leave, archive),
 * Members (who is in it, adding and removing them) and Pinned. A page of its own on phones.
 */
import type { ChannelHeader, Message } from "@audit/domain/chat/schema"
import type { ChannelId, UserId } from "@audit/domain/ids"
import { Avatar } from "@audit/kit/avatar"
import { Badge } from "@audit/kit/badge"
import { Button, IconButton } from "@audit/kit/button"
import { EmptyState } from "@audit/kit/empty"
import { Field, Input } from "@audit/kit/field"
import { MultiSelect, Select } from "@audit/kit/select"
import { Tabs } from "@audit/kit/tabs"
import { Switch } from "@audit/kit/choice"
import { callApi } from "@audit/web-core/api"
import { refusal } from "@audit/web-core/actions/run"
import { channelTitle } from "@audit/web-core/chat/channel-title"
import { isMuted, isRoom, type DetailsTab } from "@audit/web-core/chat/model"
import { channelQuery, chatKeys, pinsQuery } from "@audit/web-core/chat/queries"
import { setStarred, starredChannels } from "@audit/web-core/chat/starred"
import { formatFullDateTime } from "@audit/web-core/time"
import { membersQuery } from "@audit/web-core/queries"
import { joinLines, saveText, TextConflict, type TextBase } from "@audit/web-core/text-conflict"
import { toast } from "@audit/web-core/toast"
import { t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import { useNavigate } from "@tanstack/solid-router"
import Pin from "lucide-solid/icons/pin"
import UserMinus from "lucide-solid/icons/user-minus"
import XIcon from "lucide-solid/icons/x"
import { createSignal, For, onMount, Show } from "solid-js"
import { askFirst } from "../actions/entity-menu.tsx"
import { RichTextView } from "../editor/index.ts"
import { fromStore } from "../lib/reactive.ts"
import { type ConflictChoice, TextConflictDialog } from "../lib/text-conflict-dialog.tsx"

export interface DetailsPaneProps {
  readonly header: ChannelHeader
  readonly tab: DetailsTab
  readonly meId: string
  readonly onTab: (tab: DetailsTab) => void
  readonly onClose: () => void
  /** Scrolls the conversation to a pinned message. */
  readonly onJump: (message: Message) => void
}

const MUTE_HOURS = [1, 8, 24] as const

export const DetailsPane = (props: DetailsPaneProps) => {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const channel = () => props.header.channel
  const channelId = () => channel().id as ChannelId
  const manager = () => props.header.myRole === "manager"
  const stars = fromStore(starredChannels)
  let element: HTMLElement | undefined

  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: chatKeys.channel(channelId()) }),
      queryClient.invalidateQueries({ queryKey: chatKeys.channels }),
    ])
  const run = async (request: () => Promise<unknown>, done?: string) => {
    try {
      await request()
      await refresh()
      if (done !== undefined) toast({ tone: "success", title: done })
    } catch (caught) {
      toast({ tone: "error", title: refusal(caught) })
    }
  }

  onMount(() => element?.querySelector<HTMLElement>("[role=tab][aria-selected=true]")?.focus())

  return (
    <aside
      ref={(aside) => {
        element = aside
        // Escape anywhere in the pane closes it, unless a control inside used the key.
        aside.addEventListener("keydown", (event) => {
          if (event.key !== "Escape" || event.defaultPrevented) return
          event.preventDefault()
          props.onClose()
        })
      }}
      aria-label={t`Details`}
      class="flex min-h-0 w-full flex-col bg-surface md:w-90 md:border-s md:border-line"
    >
      <div class="flex min-h-14.5 shrink-0 items-center gap-2 border-b border-line ps-4 pe-2">
        <h2 class="min-w-0 flex-1 truncate text-lg font-semibold text-fg-strong">{t`Details`}</h2>
        <IconButton icon={XIcon} size="sm" label={t`Close details`} onClick={props.onClose} />
      </div>
      <Tabs
        class="min-h-0 flex-1 overflow-y-auto px-4"
        label={t`Details`}
        value={props.tab}
        onChange={(value) => props.onTab(value as DetailsTab)}
        items={[
          { value: "about", label: t`About`, content: <About /> },
          {
            value: "members",
            label: t`Members`,
            count: props.header.members.length,
            content: <Members />,
          },
          { value: "pins", label: t`Pinned`, count: props.header.pinCount, content: <Pins /> },
        ]}
      />
    </aside>
  )

  function About() {
    const [name, setName] = createSignal(channel().name)
    const [topic, setTopic] = createSignal(channel().topic)
    const room = () => isRoom(channel())
    type Text = { readonly name: string; readonly topic: string }
    /** The name and topic the typing started from, with their version. */
    let from: TextBase<Text> | undefined
    const startTyping = () => {
      from ??= {
        value: { name: channel().name, topic: channel().topic },
        version: channel().version,
      }
    }
    const [conflict, setConflict] = createSignal<{ theirs: Text; version: number; mine: Text }>()
    const send = async (mine: Text, base: TextBase<Text>) => {
      await saveText({
        base,
        mine,
        same: (a, b) => a.name === b.name && a.topic === b.topic,
        send: (value, version) =>
          callApi((api) =>
            api.chat.updateChannel({
              params: { channelId: channelId() },
              payload: {
                ...(room() && manager() && value.name !== base.value.name
                  ? { name: value.name }
                  : {}),
                topic: value.topic,
                ...(version === undefined ? {} : { version }),
              },
            }),
          ),
        latest: async () => {
          const latest = await queryClient.fetchQuery({
            ...channelQuery(channelId()),
            staleTime: 0,
          })
          const value = { name: latest.channel.name, topic: latest.channel.topic }
          return { value, version: latest.channel.version }
        },
      })
      from = undefined
      await refresh()
      toast({ tone: "success", title: t`Details saved` })
    }
    const submit = async (mine: Text, base: TextBase<Text>) => {
      try {
        await send(mine, base)
      } catch (caught) {
        if (caught instanceof TextConflict) {
          const theirs = caught.theirs as Text
          setConflict({ theirs, version: caught.version, mine })
        } else toast({ tone: "error", title: refusal(caught) })
      }
    }
    const save = (event: SubmitEvent) => {
      event.preventDefault()
      startTyping()
      const mine = {
        name: room() && manager() ? name().trim() : channel().name,
        topic: topic().trim(),
      }
      void submit(mine, from ?? { value: mine, version: channel().version })
    }
    const choose = (choice: ConflictChoice) => {
      const found = conflict()
      setConflict(undefined)
      if (found === undefined) return
      if (choice === "theirs") {
        from = undefined
        setName(found.theirs.name)
        setTopic(found.theirs.topic)
        return
      }
      const mine =
        choice === "both"
          ? { name: found.mine.name, topic: joinLines(found.theirs.topic, found.mine.topic) }
          : found.mine
      setName(mine.name)
      setTopic(mine.topic)
      from = { value: found.theirs, version: found.version }
      void submit(mine, from)
    }
    const shown = (text: Text) => (
      <dl class="flex flex-col gap-1 text-sm">
        <Show when={room()}>
          <dt class="text-fg-subtle">{t`Name`}</dt>
          <dd dir="auto">{text.name}</dd>
        </Show>
        <dt class="text-fg-subtle">{t`Topic`}</dt>
        <dd dir="auto">{text.topic === "" ? "—" : text.topic}</dd>
      </dl>
    )
    const notify = () =>
      isMuted(channel()) && channel().notifyLevel !== "none"
        ? "muted"
        : (channel().notifyLevel ?? "all")
    const setNotify = (value: string) => {
      const hours = value.startsWith("mute:") ? Number(value.slice(5)) : null
      void run(() =>
        callApi((api) =>
          api.chat.setNotify({
            params: { channelId: channelId() },
            payload:
              hours === null
                ? { level: value as "all" | "mentions" | "none", mutedUntil: null }
                : {
                    level: channel().notifyLevel ?? "all",
                    mutedUntil: new Date(Date.now() + hours * 3_600_000),
                  },
          }),
        ),
      )
    }
    return (
      <div class="flex flex-col gap-6 py-4">
        <form class="flex flex-col gap-4" onSubmit={save}>
          <Show when={room()}>
            <Field label={t`Name`}>
              <Input
                value={name()}
                readOnly={!manager()}
                onInput={(event) => {
                  startTyping()
                  setName(event.currentTarget.value)
                }}
              />
            </Field>
          </Show>
          <Field
            label={t`Topic`}
            help={t`One line under the name, for what the conversation is about.`}
          >
            <Input
              value={topic()}
              dir="auto"
              onInput={(event) => {
                startTyping()
                setTopic(event.currentTarget.value)
              }}
            />
          </Field>
          <div>
            <Button
              type="submit"
              size="sm"
              disabled={topic() === channel().topic && name() === channel().name}
            >
              {t`Save`}
            </Button>
          </div>
        </form>
        <TextConflictDialog
          open={conflict() !== undefined}
          theirs={<Show when={conflict()}>{(found) => shown(found().theirs)}</Show>}
          mine={<Show when={conflict()}>{(found) => shown(found().mine)}</Show>}
          onChoose={choose}
          onClose={() => setConflict(undefined)}
        />
        <section class="flex flex-col gap-3" aria-labelledby="details-notify">
          <h3
            id="details-notify"
            class="text-sm font-semibold text-fg-strong"
          >{t`Notifications`}</h3>
          <Select
            label={t`Notify me about`}
            value={notify() === "muted" ? undefined : notify()}
            placeholder={t`Muted for now`}
            onChange={setNotify}
            options={[
              { value: "all", label: t`All messages` },
              { value: "mentions", label: t`Mentions only` },
              { value: "none", label: t`Nothing` },
              ...MUTE_HOURS.map((hours) => ({
                value: `mute:${hours}`,
                label: hours === 1 ? t`Mute for 1 hour` : t`Mute for ${hours} hours`,
              })),
            ]}
          />
          <Switch
            label={t`Starred`}
            checked={stars().includes(channel().id)}
            onChange={(checked) => setStarred(channel().id, checked)}
          />
        </section>
        <section class="flex flex-col items-start gap-2" aria-labelledby="details-leave">
          <h3 id="details-leave" class="text-sm font-semibold text-fg-strong">{t`Membership`}</h3>
          <Show when={room() && channel().isMember}>
            <Button
              size="sm"
              variant="secondary-destructive"
              onClick={() =>
                askFirst(
                  {
                    title: t`Leave “${channel().name}”?`,
                    description: t`You will stop receiving messages from this channel.`,
                    confirmLabel: t`Leave`,
                  },
                  () =>
                    void run(
                      () =>
                        callApi((api) =>
                          api.chat.leaveChannel({ params: { channelId: channelId() } }),
                        ),
                      t`Left channel`,
                    ).then(() => navigate({ href: "/chat" })),
                )
              }
            >
              {t`Leave channel`}
            </Button>
          </Show>
          <Show when={room() && manager()}>
            <Show
              when={channel().archivedAt === null}
              fallback={
                <Button
                  size="sm"
                  onClick={() =>
                    void run(
                      () =>
                        callApi((api) =>
                          api.chat.unarchiveChannel({ params: { channelId: channelId() } }),
                        ),
                      t`Channel unarchived`,
                    )
                  }
                >
                  {t`Unarchive channel`}
                </Button>
              }
            >
              <Button
                size="sm"
                variant="secondary-destructive"
                onClick={() =>
                  askFirst(
                    {
                      title: t`Archive “${channel().name}”?`,
                      description: t`The channel becomes read-only for everyone.`,
                      confirmLabel: t`Archive`,
                    },
                    () =>
                      void run(
                        () =>
                          callApi((api) =>
                            api.chat.archiveChannel({ params: { channelId: channelId() } }),
                          ),
                        t`Channel archived`,
                      ),
                  )
                }
              >
                {t`Archive channel`}
              </Button>
            </Show>
          </Show>
        </section>
      </div>
    )
  }

  function Members() {
    const members = useQuery(() => ({ ...membersQuery, enabled: manager() }))
    const [adding, setAdding] = createSignal<Array<string>>([])
    const inside = () => new Set(props.header.members.map((member) => member.userId as string))
    // Not read while pending: that would take the whole conversation off the screen.
    const options = () =>
      ((members.isPending ? undefined : members.data) ?? [])
        .filter((member) => !inside().has(member.userId) && member.deactivatedAt === null)
        .map((member) => ({
          value: member.userId,
          label: member.displayName,
          person: { name: member.displayName },
        }))
    const add = (event: SubmitEvent) => {
      event.preventDefault()
      const userIds = adding() as Array<UserId>
      if (userIds.length === 0) return
      void run(
        () =>
          callApi((api) =>
            api.chat.addMembers({ params: { channelId: channelId() }, payload: { userIds } }),
          ),
        userIds.length === 1 ? t`Person added` : t`People added`,
      ).then(() => setAdding([]))
    }
    return (
      <div class="flex flex-col gap-4 py-4">
        <Show when={manager() && isRoom(channel())}>
          <form class="flex items-end gap-2" onSubmit={add}>
            <MultiSelect
              class="min-w-0 flex-1"
              label={t`Add people`}
              placeholder={t`Search people…`}
              options={options()}
              value={adding()}
              onChange={setAdding}
            />
            <Button type="submit" disabled={adding().length === 0}>
              {t`Add`}
            </Button>
          </form>
        </Show>
        <ul class="flex flex-col" aria-label={t`Members of ${channelTitle(channel())}`}>
          <For each={props.header.members}>
            {(member) => (
              <li class="flex min-h-11 items-center gap-3 py-1">
                <Avatar name={member.name} size="sm" decorative />
                <span class="min-w-0 flex-1 truncate text-sm text-fg" dir="auto">
                  {member.name}
                  <Show when={member.userId === props.meId}>
                    <span class="text-fg-subtle"> {t`(you)`}</span>
                  </Show>
                </span>
                <Show when={member.role === "manager"}>
                  <Badge>{t`Manager`}</Badge>
                </Show>
                <Show when={manager() && isRoom(channel()) && member.userId !== props.meId}>
                  <IconButton
                    icon={UserMinus}
                    size="sm"
                    label={t`Remove ${member.name}`}
                    onClick={() =>
                      askFirst(
                        {
                          title: t`Remove ${member.name}?`,
                          description: t`They stop seeing this channel's messages.`,
                          confirmLabel: t`Remove`,
                        },
                        () =>
                          void run(
                            () =>
                              callApi((api) =>
                                api.chat.removeMember({
                                  params: { channelId: channelId() },
                                  payload: { userIds: [member.userId] },
                                }),
                              ),
                            t`Removed`,
                          ),
                      )
                    }
                  />
                </Show>
              </li>
            )}
          </For>
        </ul>
      </div>
    )
  }

  function Pins() {
    const pins = useQuery(() => pinsQuery(channelId()))
    return (
      <Show
        when={!pins.isPending && (pins.data ?? []).length > 0}
        fallback={
          <EmptyState
            size="sm"
            class="my-4"
            icon={Pin}
            title={pins.isPending ? t`Loading pinned messages…` : t`No pinned messages`}
            description={t`Pin a message from its menu to keep it here.`}
          />
        }
      >
        <ul class="flex flex-col gap-2 py-4">
          <For each={pins.data}>
            {(message) => (
              <li>
                <button
                  type="button"
                  class="flex w-full flex-col gap-1 rounded-lg p-3 text-start ring-1 ring-line hover:bg-tint"
                  onClick={() => props.onJump(message)}
                >
                  <span class="flex items-baseline gap-2 text-xs">
                    <span class="font-semibold text-fg-strong">{message.author.name}</span>
                    <span class="text-fg-subtle">{formatFullDateTime(message.createdAt)}</span>
                  </span>
                  <span class="line-clamp-4 text-sm text-fg" dir="auto">
                    <RichTextView doc={message.body} variant="compact" />
                  </span>
                </button>
              </li>
            )}
          </For>
        </ul>
      </Show>
    )
  }
}
