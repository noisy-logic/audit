import { t as tMacro } from "@lingui/core/macro"
import { Plural, Trans, useLingui } from "@lingui/react/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { createFileRoute, Link } from "@tanstack/react-router"
import { Schema } from "effect"
import { useState } from "react"
import type { Member } from "@audit/domain/identity/schema"
import type { WorkspaceRole } from "@audit/domain/roles"
import { Button } from "@audit/ui/button.tsx"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@audit/ui/dialog.tsx"
import { Input } from "@audit/ui/input.tsx"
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
import { Copy, FileText, Hash, ShieldCheck, ShieldOff, UserPlus, Users, X } from "lucide-react"
import { toast } from "sonner"
import { EntityActionsButton, EntityContextMenu } from "../components/actions/entity-menu.tsx"
import { EmptyState, ErrorMessage, LoadingRows, PageHeader } from "../components/feedback.tsx"
import { FilterBar, FilterOptions } from "../components/filter-bar.tsx"
import {
  StatusBadge,
  TableSkeleton,
  applySearchPatch,
  type SearchPatch,
} from "../components/settings/parts.tsx"
import { formatDate } from "@audit/web-core/format"
import { callApi } from "@audit/web-core/api"
import { relativeTime } from "@audit/web-core/inbox"
import { membersQuery, keys } from "@audit/web-core/queries"

/** Filters live in the URL, so a filtered list can be shared and survives a reload. */
const MembersSearch = Schema.Struct({
  q: Schema.optionalKey(Schema.String),
  role: Schema.optionalKey(Schema.Literals(["owner", "admin", "member", "guest"])),
  status: Schema.optionalKey(Schema.Literals(["active", "deactivated"])),
  twoFactor: Schema.optionalKey(Schema.Literals(["on", "off"])),
})
type MembersSearch = typeof MembersSearch.Type

export const Route = createFileRoute("/_app/admin/members")({
  validateSearch: Schema.toStandardSchemaV1(MembersSearch),
  staticData: { crumb: () => ({ label: tMacro`Members` }) },
  component: MembersPage,
})

const ROLES = ["owner", "admin", "member", "guest"] as const

function useRoleLabel() {
  const { t } = useLingui()
  return (role: WorkspaceRole) => {
    switch (role) {
      case "owner":
        return t`Owner`
      case "admin":
        return t`Admin`
      case "member":
        return t`Member`
      case "guest":
        return t`Guest`
    }
  }
}

const matches = (member: Member, search: MembersSearch) => {
  const text = search.q?.toLocaleLowerCase()
  return (
    (text === undefined ||
      member.displayName.toLocaleLowerCase().includes(text) ||
      member.email.toLocaleLowerCase().includes(text)) &&
    (search.role === undefined || member.role === search.role) &&
    (search.status === undefined ||
      (search.status === "active") === (member.deactivatedAt === null)) &&
    (search.twoFactor === undefined || (search.twoFactor === "on") === member.twoFactorEnabled)
  )
}

function MembersPage() {
  const { t } = useLingui()
  const members = useQuery(membersQuery)
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const roleLabel = useRoleLabel()
  const [resetLink, setResetLink] = useState<string | null>(null)
  const [channelPickerFor, setChannelPickerFor] = useState<Member | null>(null)
  const [notesPickerFor, setNotesPickerFor] = useState<Member | null>(null)

  const patch = (next: SearchPatch<MembersSearch>) =>
    void navigate({ search: (previous) => applySearchPatch(previous, next), replace: true })

  const all = members.data ?? []
  const shown = all.filter((member) => matches(member, search))
  const statusLabel = { active: t`Active`, deactivated: t`Deactivated` } as const
  const twoFactorLabel = { on: t`On`, off: t`Off` } as const

  const target = (member: Member) =>
    ({
      kind: "member",
      member,
      onOpenChannel: () => setChannelPickerFor(member),
      onOpenNotes: () => setNotesPickerFor(member),
      onResetLink: setResetLink,
    }) as const

  return (
    <>
      <PageHeader
        title={t`Members`}
        description={t`People in this workspace and their access.`}
        actions={
          <Button render={<Link to="/admin/invites" />}>
            <UserPlus aria-hidden="true" />
            <Trans>Invite people</Trans>
          </Button>
        }
      />
      {resetLink !== null && (
        <ResetLinkNotice url={resetLink} onDismiss={() => setResetLink(null)} />
      )}
      <PendingSignups membersFailed={members.isError} />
      <FilterBar
        label={t`Member filters`}
        search={{
          label: t`Search by name or email`,
          value: search.q ?? "",
          onChange: (value) => patch({ q: value === "" ? undefined : value }),
        }}
        filters={[
          {
            id: "role",
            label: t`Role`,
            value: search.role === undefined ? undefined : roleLabel(search.role),
            onClear: () => patch({ role: undefined }),
            editor: (close) => (
              <FilterOptions
                label={t`Role`}
                options={ROLES.map((role) => ({ value: role, label: roleLabel(role) }))}
                value={search.role}
                onPick={(value) => {
                  patch({ role: ROLES.find((role) => role === value) })
                  close()
                }}
              />
            ),
          },
          {
            id: "status",
            label: t`Status`,
            value: search.status === undefined ? undefined : statusLabel[search.status],
            onClear: () => patch({ status: undefined }),
            editor: (close) => (
              <FilterOptions
                label={t`Status`}
                options={[
                  { value: "active", label: statusLabel.active },
                  { value: "deactivated", label: statusLabel.deactivated },
                ]}
                value={search.status}
                onPick={(value) => {
                  patch({ status: value === "deactivated" ? "deactivated" : "active" })
                  close()
                }}
              />
            ),
          },
          {
            id: "twoFactor",
            label: t`Two-factor`,
            value: search.twoFactor === undefined ? undefined : twoFactorLabel[search.twoFactor],
            onClear: () => patch({ twoFactor: undefined }),
            editor: (close) => (
              <FilterOptions
                label={t`Two-factor`}
                options={[
                  { value: "on", label: twoFactorLabel.on },
                  { value: "off", label: twoFactorLabel.off },
                ]}
                value={search.twoFactor}
                onPick={(value) => {
                  patch({ twoFactor: value === "on" ? "on" : "off" })
                  close()
                }}
              />
            ),
          },
        ]}
        onClear={() =>
          patch({ q: undefined, role: undefined, status: undefined, twoFactor: undefined })
        }
      />
      {members.isError ? (
        <ErrorMessage error={members.error} onRetry={() => void members.refetch()} />
      ) : (
        <TableCard
          footer={
            members.data === undefined ? undefined : (
              <span>
                {shown.length === all.length ? (
                  <Plural value={all.length} one="# member" other="# members" />
                ) : (
                  <Trans>
                    {shown.length} of <Plural value={all.length} one="# member" other="# members" />
                  </Trans>
                )}
              </span>
            )
          }
        >
          {members.isPending ? (
            <TableSkeleton label={t`Loading members`} />
          ) : shown.length === 0 ? (
            <div className="p-4">
              <EmptyState
                icon={Users}
                title={t`No members match these filters`}
                description={t`Clear the filters to see everyone in the workspace.`}
                action={
                  <Button
                    variant="outline"
                    onClick={() =>
                      patch({
                        q: undefined,
                        role: undefined,
                        status: undefined,
                        twoFactor: undefined,
                      })
                    }
                  >
                    <Trans>Clear filters</Trans>
                  </Button>
                }
              />
            </div>
          ) : (
            <Table stacked aria-label={t`Members`}>
              <TableHeader>
                <TableRow>
                  <TableHead>
                    <Trans>Name</Trans>
                  </TableHead>
                  <TableHead>
                    <Trans>Role</Trans>
                  </TableHead>
                  <TableHead>
                    <Trans>Two-factor</Trans>
                  </TableHead>
                  <TableHead>
                    <Trans>Status</Trans>
                  </TableHead>
                  <TableHead className="hidden lg:table-cell">
                    <Trans>Joined</Trans>
                  </TableHead>
                  <TableHead className="hidden xl:table-cell">
                    <Trans>Last seen</Trans>
                  </TableHead>
                  <TableActionsHead label={t`Actions`} />
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map((member) => {
                  const deactivated = member.deactivatedAt !== null
                  const status = (
                    <StatusBadge tone={deactivated ? "neutral" : "success"}>
                      {deactivated ? statusLabel.deactivated : statusLabel.active}
                    </StatusBadge>
                  )
                  const twoFactor = (
                    <StatusBadge
                      tone={member.twoFactorEnabled ? "success" : "neutral"}
                      icon={member.twoFactorEnabled ? ShieldCheck : ShieldOff}
                    >
                      {member.twoFactorEnabled ? t`2FA on` : t`2FA off`}
                    </StatusBadge>
                  )
                  return (
                    <EntityContextMenu key={member.userId} target={target(member)}>
                      <TableRow className={deactivated ? "text-fg-muted" : undefined}>
                        <TableCell label={t`Name`} className="max-w-80">
                          <div className="truncate font-medium text-fg">{member.displayName}</div>
                          <div className="truncate text-sm text-fg-muted">{member.email}</div>
                          <div className="mt-1.5 flex flex-wrap gap-1.5 sm:hidden">
                            <span className="text-sm">{roleLabel(member.role)}</span>
                            {twoFactor}
                            {status}
                          </div>
                        </TableCell>
                        <TableCell label={t`Role`} className="max-sm:hidden">
                          {roleLabel(member.role)}
                        </TableCell>
                        <TableCell label={t`Two-factor`} className="max-sm:hidden">
                          {twoFactor}
                        </TableCell>
                        <TableCell label={t`Status`} className="max-sm:hidden">
                          {status}
                        </TableCell>
                        <TableCell className="hidden text-fg-muted lg:table-cell">
                          {formatDate(member.joinedAt)}
                        </TableCell>
                        <TableCell className="hidden text-fg-muted xl:table-cell">
                          {member.lastSeenAt === null ? t`Never` : relativeTime(member.lastSeenAt)}
                        </TableCell>
                        <TableActionsCell>
                          <EntityActionsButton
                            target={target(member)}
                            label={t`Actions for ${member.displayName}`}
                          />
                        </TableActionsCell>
                      </TableRow>
                    </EntityContextMenu>
                  )
                })}
              </TableBody>
            </Table>
          )}
        </TableCard>
      )}
      {channelPickerFor !== null && (
        <ChannelPicker member={channelPickerFor} onClose={() => setChannelPickerFor(null)} />
      )}
      {notesPickerFor !== null && (
        <NotesPicker member={notesPickerFor} onClose={() => setNotesPickerFor(null)} />
      )}
    </>
  )
}

function useCopy() {
  const { t } = useLingui()
  return (text: string) =>
    navigator.clipboard.writeText(text).then(
      () => toast.success(t`Link copied`),
      () => toast.error(t`Could not copy`),
    )
}

/** A one-time link to hand over privately; it is shown once, so it stays until dismissed. */
function ResetLinkNotice({
  url,
  onDismiss,
}: {
  readonly url: string
  readonly onDismiss: () => void
}) {
  const { t } = useLingui()
  const copy = useCopy()
  return (
    <section
      aria-label={t`Password reset link`}
      className="mb-4 space-y-2 rounded-lg border border-hairline bg-surface p-4"
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="font-medium text-fg-strong">
            <Trans>Password reset link</Trans>
          </h2>
          <p className="text-fg-muted">
            <Trans>Share it privately. It works once and expires soon.</Trans>
          </p>
        </div>
        <Button variant="ghost" size="icon-sm" aria-label={t`Dismiss`} onClick={onDismiss}>
          <X aria-hidden="true" />
        </Button>
      </div>
      <div className="flex gap-2">
        <Input
          readOnly
          value={url}
          aria-label={t`Password reset link`}
          className="font-mono text-sm"
        />
        <Button variant="outline" onClick={() => void copy(url)}>
          <Copy aria-hidden="true" />
          <Trans>Copy</Trans>
        </Button>
      </div>
    </section>
  )
}

/**
 * Sign-ups waiting for an admin (only when the server sends no mail). Approving opens the account;
 * rejecting drops the request. Shown only while there is something to decide.
 */
function PendingSignups({ membersFailed }: { readonly membersFailed: boolean }) {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const copy = useCopy()
  const pending = useQuery({
    queryKey: ["admin", "signups"],
    queryFn: () => callApi((api) => api.admin.pendingSignups()),
  })
  const decide = useMutation({
    mutationFn: async ({ id, approve }: { readonly id: string; readonly approve: boolean }) => {
      if (!approve) {
        await callApi((api) => api.admin.rejectSignup({ params: { id } }))
        return null
      }
      const { url } = await callApi((api) => api.admin.approveSignup({ params: { id } }))
      return url
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["admin", "signups"] })
      await queryClient.invalidateQueries({ queryKey: keys.members })
    },
  })
  const approvedLink = typeof decide.data === "string" ? decide.data : null
  const requests = pending.data ?? []

  if (pending.isError) {
    // When the whole workspace is unreachable the member list already shows the error card.
    if (membersFailed) return null
    return (
      <div className="mb-6">
        <ErrorMessage error={pending.error} size="sm" onRetry={() => void pending.refetch()} />
      </div>
    )
  }
  // Approving the last request empties the list; the link must stay on screen until the admin copies it.
  if (requests.length === 0 && approvedLink === null) return null
  return (
    <section aria-labelledby="pending-signups" className="mb-6 space-y-3">
      <h2 id="pending-signups" className="text-lg font-semibold text-fg-strong">
        <Trans>Pending sign-ups</Trans>
      </h2>
      {decide.error !== null && <ErrorMessage error={decide.error} />}
      {approvedLink !== null && (
        <div className="space-y-2 rounded-lg border border-hairline bg-surface p-4">
          <p className="font-medium text-fg-strong">
            <Trans>Approved. Send this invite link to the person:</Trans>
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 rounded-md bg-recessed px-2 py-1.5 font-mono text-sm break-all">
              {approvedLink}
            </code>
            <Button variant="outline" onClick={() => void copy(approvedLink)}>
              <Copy aria-hidden="true" />
              <Trans>Copy invite link</Trans>
            </Button>
          </div>
        </div>
      )}
      {requests.length > 0 && (
        <TableCard>
          <Table stacked aria-label={t`Pending sign-ups`}>
            <TableHeader>
              <TableRow>
                <TableHead>
                  <Trans>Name</Trans>
                </TableHead>
                <TableHead>
                  <Trans>Email</Trans>
                </TableHead>
                <TableHead>
                  <Trans>Requested</Trans>
                </TableHead>
                <TableHead className="text-end">
                  <span className="sr-only">
                    <Trans>Actions</Trans>
                  </span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {requests.map((request) => (
                <TableRow key={request.id}>
                  <TableCell label={t`Name`} className="font-medium">
                    {request.name || <span className="text-fg-muted">{t`No name given`}</span>}
                  </TableCell>
                  <TableCell label={t`Email`}>{request.email}</TableCell>
                  <TableCell label={t`Requested`} className="text-fg-muted">
                    {relativeTime(request.requestedAt)}
                  </TableCell>
                  <TableCell className="text-end max-sm:pt-2!">
                    <div className="flex justify-end gap-2 max-sm:justify-start">
                      <Button
                        size="sm"
                        disabled={decide.isPending}
                        onClick={() => decide.mutate({ id: request.id, approve: true })}
                      >
                        <Trans>Approve</Trans>
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={decide.isPending}
                        onClick={() => decide.mutate({ id: request.id, approve: false })}
                      >
                        <Trans>Reject</Trans>
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableCard>
      )}
    </section>
  )
}

/**
 * Lists the member's private channels, exactly what the admin read path opens; DMs and group DMs
 * are never listed. Opening one shows it in admin read-only mode.
 */
function ChannelPicker({
  member,
  onClose,
}: {
  readonly member: Member
  readonly onClose: () => void
}) {
  const { t } = useLingui()
  const channels = useQuery({
    queryKey: ["admin", "member-channels", member.userId],
    queryFn: () =>
      callApi((api) => api.chat.adminMemberChannels({ params: { userId: member.userId } })),
  })
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            <Trans>Private channels</Trans>
          </DialogTitle>
          <DialogDescription>
            {t`Private channels that ${member.displayName} belongs to. Opening one is read-only and recorded in the audit log. Direct messages stay private.`}
          </DialogDescription>
        </DialogHeader>
        {channels.isPending && <LoadingRows rows={2} />}
        {channels.isError && (
          <ErrorMessage error={channels.error} onRetry={() => void channels.refetch()} />
        )}
        {channels.data !== undefined && channels.data.length === 0 && (
          <EmptyState icon={Hash} title={t`No private channels.`} />
        )}
        {channels.data !== undefined && channels.data.length > 0 && (
          <ul className="grid gap-1">
            {channels.data.map((channel) => (
              <li key={channel.id}>
                <Link
                  to="/admin/channels/$channelId"
                  params={{ channelId: channel.id }}
                  onClick={onClose}
                  className="flex min-h-11 items-center gap-2 rounded-md px-3 py-2 hover:bg-tint md:min-h-9"
                >
                  <Hash aria-hidden="true" className="size-4 text-fg-muted" />
                  {channel.name}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  )
}

/**
 * Lists the member's personal notes (daily notes), exactly what the admin read path opens. The
 * listing is recorded; opening a note shows it read-only and is recorded too.
 */
function NotesPicker({
  member,
  onClose,
}: {
  readonly member: Member
  readonly onClose: () => void
}) {
  const { t } = useLingui()
  const notes = useQuery({
    queryKey: ["admin", "member-docs", member.userId],
    queryFn: () =>
      callApi((api) => api.docs.adminMemberDocs({ params: { userId: member.userId } })),
  })
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            <Trans>Personal notes</Trans>
          </DialogTitle>
          <DialogDescription>
            {t`Daily notes that ${member.displayName} keeps privately. Opening one is read-only and recorded in the audit log.`}
          </DialogDescription>
        </DialogHeader>
        {notes.isPending && <LoadingRows rows={2} />}
        {notes.isError && <ErrorMessage error={notes.error} onRetry={() => void notes.refetch()} />}
        {notes.data !== undefined && notes.data.length === 0 && (
          <EmptyState icon={FileText} title={t`No personal notes.`} />
        )}
        {notes.data !== undefined && notes.data.length > 0 && (
          <ul className="grid max-h-96 gap-1 overflow-y-auto">
            {notes.data.map((note) => (
              <li key={note.id}>
                <Link
                  to="/admin/docs/$docId"
                  params={{ docId: note.id }}
                  onClick={onClose}
                  className="flex min-h-11 items-center gap-2 rounded-md px-3 py-2 hover:bg-tint md:min-h-9"
                >
                  <FileText aria-hidden="true" className="size-4 text-fg-muted" />
                  {note.title || t`Untitled`}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  )
}
