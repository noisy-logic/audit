import type { Member } from "@audit/domain/identity/schema"
import { Badge } from "@audit/kit/badge"
import { Button } from "@audit/kit/button"
import { Dialog } from "@audit/kit/dialog"
import { EmptyState, ErrorState } from "@audit/kit/empty"
import { SearchField } from "@audit/kit/field"
import { SkeletonText } from "@audit/kit/skeleton"
import { button, cx } from "@audit/kit/recipes.ts"
import { SettingsRow, SettingsSection } from "@audit/kit/settings"
import type { MenuEntry } from "@audit/kit/menu"
import { DataTable } from "@audit/kit/table"
import { entityActions } from "@audit/web-core/actions/entity"
import type { EntityAction } from "@audit/web-core/actions/types"
import { holds, pendingSignupsQuery } from "@audit/web-core/admin"
import { callApi } from "@audit/web-core/api"
import { adminMemberChannelsQuery } from "@audit/web-core/chat/queries"
import { adminMemberDocsQuery } from "@audit/web-core/docs/queries"
import { dayOf, formatDate, today } from "@audit/web-core/time"
import { membersQuery, sessionQuery } from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import { Link, useNavigate, useRouter } from "@tanstack/solid-router"
import FileText from "lucide-solid/icons/file-text"
import Hash from "lucide-solid/icons/hash"
import Shield from "lucide-solid/icons/shield"
import UserPlus from "lucide-solid/icons/user-plus"
import { createMemo, createSignal, For, Match, Show, Suspense, Switch } from "solid-js"
import { lazy } from "../lib/lazy.ts"
import { actionEntries, askFirst } from "../actions/entity-menu.tsx"
import { useTypedQuery } from "../lib/query-signal.ts"
import { Allowed, applyChange, SettingsScreen } from "../settings/frame.tsx"
import { hasScreen } from "../shell/nav.ts"
import { roleName, LinkField } from "./people-shared.tsx"

// Opened from a row's menu, rarely: loaded then.
const MemberAccess = lazy(() => import("./member-access.tsx"))

/** Members and guests, with each one's actions; sign-ups waiting for approval above them. */
export const AdminMembersPage = () => {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const router = useRouter()
  const session = useQuery(() => sessionQuery)
  const members = useQuery(() => membersQuery)
  const signups = useQuery(() => ({
    ...pendingSignupsQuery,
    enabled: holds(session.data ?? undefined, "members.manage"),
  }))
  const [search, setSearch] = createSignal("")
  const [link, setLink] = createSignal<string>()
  const [channelsOf, setChannelsOf] = createSignal<Member>()
  const [notesOf, setNotesOf] = createSignal<Member>()
  const [accessOf, setAccessOf] = createSignal<Member>()
  // Closed by `open`, not by unmounting: the dialog then gives focus back to the row's menu.
  const [accessOpen, setAccessOpen] = createSignal(false)

  const rows = createMemo(() => {
    const words = search().trim().toLowerCase()
    return (members.data ?? []).filter(
      (member) =>
        words === "" ||
        member.displayName.toLowerCase().includes(words) ||
        member.email.toLowerCase().includes(words),
    )
  })

  const menu = (member: Member): ReadonlyArray<MenuEntry> => {
    const groups = entityActions(
      { queryClient, navigate: (href) => void navigate({ href }) },
      {
        kind: "member",
        member,
        onResetLink: setLink,
        onOpenChannel: () => setChannelsOf(member),
        onOpenNotes: () => setNotesOf(member),
      },
      { me: session.data ?? undefined },
    )
    const changeRole = groups.flat().find((action) => action.id === "change-role")
    return [
      {
        label: t`Access and sign-in`,
        onSelect: () => {
          setAccessOpen(true)
          setAccessOf(member)
        },
      },
      ...(changeRole?.children === undefined ? [] : [roleMenu(changeRole, changeRole.children)]),
      { type: "separator" },
      ...actionEntries(groups, (action) => action.run !== undefined || action.href !== undefined),
    ]
  }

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
        actions={
          <Show when={hasScreen(router, "/admin/invites")}>
            <a href="/admin/invites" class={cx(button("primary"), "gap-2")}>
              <UserPlus size={16} aria-hidden="true" />
              {t`Invite people`}
            </a>
          </Show>
        }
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
            <SearchField
              size="sm"
              class="sm:w-64"
              aria-label={t`Search members`}
              placeholder={t`Search members`}
              value={search()}
              onValueChange={setSearch}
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
                header: t`Last sign-in`,
                width: "w-32",
                phone: "labelled",
                cell: (member) =>
                  member.deactivatedAt === null ? (
                    member.lastSeenAt === null ? (
                      <span class="whitespace-nowrap">{t`Never signed in`}</span>
                    ) : (
                      <span class="whitespace-nowrap">
                        {dayOf(member.lastSeenAt) === today()
                          ? t`Today`
                          : formatDate(member.lastSeenAt)}
                      </span>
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
        <Show when={channelsOf()}>
          {(member) => (
            <MemberChannels member={member()} onClose={() => setChannelsOf(undefined)} />
          )}
        </Show>
        <Show when={notesOf()}>
          {(member) => <MemberNotes member={member()} onClose={() => setNotesOf(undefined)} />}
        </Show>
        <Show when={accessOf()} keyed>
          {(member) => (
            <Suspense>
              <MemberAccess
                member={member}
                open={accessOpen()}
                onClose={() => setAccessOpen(false)}
              />
            </Suspense>
          )}
        </Show>
      </SettingsScreen>
    </Allowed>
  )
}

/** "Change role" as a choice of the workspace's roles, the current one (the disabled one) checked. */
const roleMenu = (action: EntityAction, roles: ReadonlyArray<EntityAction>): MenuEntry => ({
  type: "submenu",
  label: action.label,
  icon: Shield,
  entries: [
    {
      type: "radio",
      value: roles.find((role) => role.disabled === true)?.id ?? "",
      options: roles.map((role) => ({ value: role.id, label: role.label })),
      closeOnSelect: true,
      onChange: (id) => {
        const role = roles.find((choice) => choice.id === id)
        if (role?.run === undefined) return
        if (role.confirm === undefined) role.run()
        else askFirst(role.confirm, role.run)
      },
    },
  ],
})

const roleTone = (role: Member["role"]) =>
  role === "owner" || role === "admin" ? ("info" as const) : ("neutral" as const)

/**
 * The member's private channels, exactly what the administrator's read opens; direct messages
 * are never listed. Opening one shows it read-only, and the server logs it.
 */
const MemberChannels = (props: { member: Member; onClose: () => void }) => {
  const queryClient = useQueryClient()
  // Never suspends: a Suspense above would swap the whole members page for its fallback.
  const channels = useTypedQuery(() => adminMemberChannelsQuery(props.member.userId))
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose()
      }}
      title={t`Private channels`}
      description={t`Private channels ${props.member.displayName} belongs to. Opening one is read-only and recorded in the audit log. Direct messages stay private.`}
      size="md"
    >
      <Switch>
        <Match when={channels.isError}>
          <ErrorState
            size="sm"
            title={t`The channels could not be loaded.`}
            onRetry={() =>
              void queryClient.refetchQueries({
                queryKey: adminMemberChannelsQuery(props.member.userId).queryKey,
              })
            }
          />
        </Match>
        <Match when={channels.data === undefined}>
          <SkeletonText lines={2} />
        </Match>
        <Match when={channels.data?.length === 0}>
          <EmptyState icon={Hash} size="sm" title={t`No private channels`} />
        </Match>
        <Match when={channels.data}>
          {(list) => (
            <ul class="-mx-2 flex flex-col">
              <For each={list()}>
                {(channel) => (
                  <li>
                    <Link
                      to="/admin/channels/$channelId"
                      params={{ channelId: channel.id }}
                      onClick={props.onClose}
                      class="flex min-h-9 items-center gap-2 rounded-md px-2 text-sm text-fg-strong hover:bg-fill pointer-coarse:min-h-11"
                    >
                      <Hash size={14} aria-hidden="true" class="shrink-0 text-fg-subtle" />
                      <span class="truncate" dir="auto">
                        {channel.name}
                      </span>
                    </Link>
                  </li>
                )}
              </For>
            </ul>
          )}
        </Match>
      </Switch>
    </Dialog>
  )
}

/**
 * The member's personal notes (their daily notes), exactly what the administrator's read opens.
 * Listing them is recorded; opening one shows it read-only and is recorded too.
 */
const MemberNotes = (props: { member: Member; onClose: () => void }) => {
  const queryClient = useQueryClient()
  // Never suspends: a Suspense above would swap the whole members page for its fallback.
  const notes = useTypedQuery(() => adminMemberDocsQuery(props.member.userId))
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose()
      }}
      title={t`Personal notes`}
      description={t`Daily notes that ${props.member.displayName} keeps privately. Opening one is read-only and recorded in the audit log.`}
      size="md"
    >
      <Switch>
        <Match when={notes.isError}>
          <ErrorState
            size="sm"
            title={t`The notes could not be loaded.`}
            onRetry={() =>
              void queryClient.refetchQueries({
                queryKey: adminMemberDocsQuery(props.member.userId).queryKey,
              })
            }
          />
        </Match>
        <Match when={notes.data === undefined}>
          <SkeletonText lines={2} />
        </Match>
        <Match when={notes.data?.length === 0}>
          <EmptyState icon={FileText} size="sm" title={t`No personal notes.`} />
        </Match>
        <Match when={notes.data}>
          {(list) => (
            <ul class="-mx-2 flex flex-col">
              <For each={list()}>
                {(note) => (
                  <li>
                    <Link
                      to="/admin/docs/$docId"
                      params={{ docId: note.id }}
                      onClick={props.onClose}
                      class="flex min-h-9 items-center gap-2 rounded-md px-2 text-sm text-fg-strong hover:bg-fill pointer-coarse:min-h-11"
                    >
                      <FileText size={14} aria-hidden="true" class="shrink-0 text-fg-subtle" />
                      <span class="truncate" dir="auto">
                        {note.title || t`Untitled`}
                      </span>
                    </Link>
                  </li>
                )}
              </For>
            </ul>
          )}
        </Match>
      </Switch>
    </Dialog>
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
