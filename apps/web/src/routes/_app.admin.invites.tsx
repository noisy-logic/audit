import { t as tMacro } from "@lingui/core/macro"
import { Plural, Trans, useLingui } from "@lingui/react/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { createFileRoute } from "@tanstack/react-router"
import { Schema } from "effect"
import { useState, type FormEvent } from "react"
import type { Invite, InviteStatus } from "@audit/domain/identity/schema"
import type { InviteId } from "@audit/domain/ids"
import { Button } from "@audit/ui/button.tsx"
import { Input } from "@audit/ui/input.tsx"
import { Label } from "@audit/ui/label.tsx"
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
import { Ban, Check, Copy, Mail, MoreHorizontal } from "lucide-react"
import { ConfirmDialog } from "../components/actions/confirm-dialog.tsx"
import { EmptyState, ErrorMessage, PageHeader, SettingsCard } from "../components/feedback.tsx"
import { FilterBar, FilterOptions } from "../components/filter-bar.tsx"
import { fieldWidth, TextField } from "../components/form.tsx"
import {
  StatusBadge,
  TableSkeleton,
  applySearchPatch,
  type SearchPatch,
  type StatusTone,
} from "../components/settings/parts.tsx"
import { formatDate, formatDateTime } from "@audit/web-core/format"
import { callApi } from "@audit/web-core/api"
import { relativeTime } from "@audit/web-core/inbox"
import { invitesQuery, keys } from "@audit/web-core/queries"
import { FIELD_LIMITS } from "@audit/web-core/forms"

const STATUSES = ["active", "used", "expired", "revoked"] as const

const InvitesSearch = Schema.Struct({
  q: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(Schema.Literals(STATUSES)),
})
type InvitesSearch = typeof InvitesSearch.Type

export const Route = createFileRoute("/_app/admin/invites")({
  validateSearch: Schema.toStandardSchemaV1(InvitesSearch),
  staticData: { crumb: () => ({ label: tMacro`Invites` }) },
  component: InvitesPage,
})

const EXPIRY_OPTIONS = [24, 72, 168, 720] as const

const INVITE_PAGE_SIZE = 10

const STATUS_TONE: Record<InviteStatus, StatusTone> = {
  active: "success",
  used: "info",
  expired: "warning",
  revoked: "danger",
}

function useStatusLabel() {
  const { t } = useLingui()
  return (status: InviteStatus) => {
    switch (status) {
      case "active":
        return t`Active`
      case "expired":
        return t`Expired`
      case "revoked":
        return t`Revoked`
      case "used":
        return t`Used`
    }
  }
}

function InvitesPage() {
  const { t } = useLingui()
  const invites = useQuery(invitesQuery)
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const statusLabel = useStatusLabel()
  const [showAll, setShowAll] = useState(false)

  const patch = (next: SearchPatch<InvitesSearch>) =>
    void navigate({ search: (previous) => applySearchPatch(previous, next), replace: true })
  const clear = () => patch({ q: undefined, status: undefined })

  const all = invites.data ?? []
  const text = search.q?.toLocaleLowerCase()
  const filtered = all.filter(
    (invite) =>
      (search.status === undefined || invite.status === search.status) &&
      (text === undefined ||
        (invite.email ?? "").toLocaleLowerCase().includes(text) ||
        (invite.note ?? "").toLocaleLowerCase().includes(text)),
  )
  const visible = showAll ? filtered : filtered.slice(0, INVITE_PAGE_SIZE)
  const filteredOut = all.length > 0 && filtered.length === 0

  return (
    <>
      <PageHeader title={t`Invites`} description={t`Invite people with a one-time link.`} />
      <div className="grid gap-6">
        <NewInviteCard />
        <section aria-labelledby="invite-list" className="space-y-3">
          <h2 id="invite-list" className="text-lg font-semibold text-fg-strong">
            <Trans>Sent invites</Trans>
          </h2>
          {all.length > 0 && (
            <FilterBar
              label={t`Invite filters`}
              search={{
                label: t`Search by email or note`,
                value: search.q ?? "",
                onChange: (value) => patch({ q: value === "" ? undefined : value }),
              }}
              filters={[
                {
                  id: "status",
                  label: t`Status`,
                  value: search.status === undefined ? undefined : statusLabel(search.status),
                  onClear: () => patch({ status: undefined }),
                  editor: (close) => (
                    <FilterOptions
                      label={t`Status`}
                      options={STATUSES.map((status) => ({
                        value: status,
                        label: statusLabel(status),
                      }))}
                      value={search.status}
                      onPick={(value) => {
                        patch({ status: STATUSES.find((status) => status === value) })
                        close()
                      }}
                    />
                  ),
                },
              ]}
              onClear={clear}
            />
          )}
          {invites.isError ? (
            <ErrorMessage error={invites.error} onRetry={() => void invites.refetch()} />
          ) : invites.isPending ? (
            <TableCard>
              <TableSkeleton rows={3} label={t`Loading invites`} />
            </TableCard>
          ) : all.length === 0 ? (
            <EmptyState
              icon={Mail}
              title={t`No invites yet`}
              description={t`Invites you create above are listed here with their status, so you can revoke one that is no longer needed.`}
            />
          ) : filteredOut ? (
            <EmptyState
              icon={Mail}
              title={t`No invites match these filters`}
              action={
                <Button variant="outline" onClick={clear}>
                  <Trans>Clear filters</Trans>
                </Button>
              }
            />
          ) : (
            <TableCard
              footer={
                <>
                  <span>
                    {filtered.length === all.length ? (
                      <Plural value={all.length} one="# invite" other="# invites" />
                    ) : (
                      <Trans>
                        {filtered.length} of{" "}
                        <Plural value={all.length} one="# invite" other="# invites" />
                      </Trans>
                    )}
                  </span>
                  {filtered.length > INVITE_PAGE_SIZE && (
                    <Button variant="ghost" size="sm" onClick={() => setShowAll(!showAll)}>
                      {showAll ? t`Show fewer` : t`Show all ${filtered.length}`}
                    </Button>
                  )}
                </>
              }
            >
              <Table stacked aria-label={t`Invites`}>
                <TableHeader>
                  <TableRow>
                    <TableHead>
                      <Trans>Invite</Trans>
                    </TableHead>
                    <TableHead>
                      <Trans>Status</Trans>
                    </TableHead>
                    <TableHead className="hidden md:table-cell">
                      <Trans>Uses</Trans>
                    </TableHead>
                    <TableHead className="hidden md:table-cell">
                      <Trans>Expires</Trans>
                    </TableHead>
                    <TableHead className="hidden lg:table-cell">
                      <Trans>Created</Trans>
                    </TableHead>
                    <TableActionsHead label={t`Actions`} />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visible.map((invite) => (
                    <InviteRow key={invite.id} invite={invite} />
                  ))}
                </TableBody>
              </Table>
            </TableCard>
          )}
        </section>
      </div>
    </>
  )
}

function InviteRow({ invite }: { readonly invite: Invite }) {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const statusLabel = useStatusLabel()
  const [confirming, setConfirming] = useState(false)
  const revoke = useMutation({
    mutationFn: (inviteId: InviteId) =>
      callApi((api) => api.invites.revoke({ params: { inviteId } })),
    onSuccess: async () => {
      setConfirming(false)
      await queryClient.invalidateQueries({ queryKey: keys.invites })
    },
  })
  const who = invite.email ?? t`Anyone with the link`
  const ended = invite.status !== "active"
  return (
    <TableRow className={ended ? "text-fg-muted" : undefined}>
      <TableCell label={t`Invite`} className="max-w-96">
        <div className={`truncate font-medium ${ended ? "" : "text-fg"}`}>{who}</div>
        <div className="truncate text-sm text-fg-muted">
          {invite.role === "guest" ? t`Guest` : t`Member`}
          {invite.note !== null && ` · ${invite.note}`}
        </div>
        {revoke.error !== null && <ErrorMessage error={revoke.error} />}
      </TableCell>
      <TableCell label={t`Status`}>
        <StatusBadge tone={STATUS_TONE[invite.status]}>{statusLabel(invite.status)}</StatusBadge>
        <span className="ms-2 text-sm text-fg-muted md:hidden">
          {invite.status === "active"
            ? t`Expires ${relativeTime(invite.expiresAt)}`
            : `${invite.useCount} / ${invite.maxUses}`}
        </span>
      </TableCell>
      <TableCell className="hidden tabular-nums md:table-cell">
        {`${invite.useCount} / ${invite.maxUses}`}
      </TableCell>
      <TableCell className="hidden md:table-cell" title={formatDateTime(invite.expiresAt)}>
        {invite.status === "active" ? relativeTime(invite.expiresAt) : "—"}
      </TableCell>
      <TableCell className="hidden text-fg-muted lg:table-cell">
        {formatDate(invite.createdAt)}
      </TableCell>
      <TableActionsCell>
        {invite.status === "active" && (
          <>
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t`Actions for invite to ${who}`}
                  />
                }
              >
                <MoreHorizontal aria-hidden="true" />
              </MenuTrigger>
              <MenuContent align="end">
                <MenuItem
                  variant="destructive"
                  disabled={revoke.isPending}
                  onClick={() => setConfirming(true)}
                >
                  <Ban aria-hidden="true" />
                  <Trans>Revoke invite</Trans>
                </MenuItem>
              </MenuContent>
            </Menu>
            <ConfirmDialog
              open={confirming}
              title={t`Revoke the invite to ${who}?`}
              description={t`The link stops working right away. Anyone who already joined with it keeps their account.`}
              confirmLabel={t`Revoke invite`}
              pending={revoke.isPending}
              onOpenChange={setConfirming}
              onConfirm={() => revoke.mutate(invite.id)}
            />
          </>
        )}
      </TableActionsCell>
    </TableRow>
  )
}

/** The invite form; the link it creates stays in the card until the next invite. */
function NewInviteCard() {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const [email, setEmail] = useState("")
  const [note, setNote] = useState("")
  const [role, setRole] = useState<"member" | "guest">("member")
  const [expiresInHours, setExpiresInHours] = useState<number>(72)
  const [created, setCreated] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  const create = useMutation({
    mutationFn: () => {
      const trimmedNote = note.trim()
      return callApi((api) =>
        api.invites.create({
          payload: {
            email: email.trim(),
            role,
            expiresInHours,
            ...(trimmedNote === "" ? {} : { note: trimmedNote }),
          },
        }),
      )
    },
    onSuccess: async (result) => {
      setCreated(result.url)
      setCopied(false)
      setEmail("")
      setNote("")
      await queryClient.invalidateQueries({ queryKey: keys.invites })
    },
  })

  const onCreate = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    create.mutate()
  }

  const copy = async (url: string) => {
    await navigator.clipboard.writeText(url)
    setCopied(true)
  }

  return (
    <SettingsCard
      title={t`New invite`}
      description={t`The link works once, for this email address. When email is set up, it is also mailed to them.`}
      onSubmit={onCreate}
      footer={
        <Button type="submit" disabled={email.trim() === "" || create.isPending}>
          {create.isPending ? t`Creating…` : t`Create invite`}
        </Button>
      }
    >
      <TextField
        name="email"
        type="email"
        width="md"
        label={t`Email`}
        autoComplete="off"
        required
        value={email}
        onChange={(event) => setEmail(event.currentTarget.value)}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="role">
            <Trans>Role</Trans>
          </Label>
          <Select
            value={role}
            onValueChange={(value) => setRole(value === "guest" ? "guest" : "member")}
            id="role"
            className={fieldWidth.full}
            options={[
              { value: "member", label: t`Member` },
              { value: "guest", label: t`Guest` },
            ]}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="expires">
            <Trans>Expires in</Trans>
          </Label>
          <Select
            value={String(expiresInHours)}
            onValueChange={(value) => setExpiresInHours(Number(value))}
            id="expires"
            className={fieldWidth.full}
            options={EXPIRY_OPTIONS.map((hours) => ({
              value: String(hours),
              label:
                hours === 24
                  ? t`1 day`
                  : hours === 72
                    ? t`3 days`
                    : hours === 168
                      ? t`1 week`
                      : t`30 days`,
            }))}
          />
        </div>
      </div>
      <TextField
        name="note"
        width="lg"
        label={t`Note (optional)`}
        hint={t`Only admins see it, e.g. who the person is or why they are joining.`}
        maxLength={FIELD_LIMITS.inviteNote}
        value={note}
        onChange={(event) => setNote(event.currentTarget.value)}
      />
      {create.error !== null && <ErrorMessage error={create.error} />}
      {created !== null && (
        <div className="space-y-2 rounded-md border border-success/30 bg-success/5 p-3">
          <Label htmlFor="invite-url">
            <Trans>Invite link</Trans>
          </Label>
          <div className="flex gap-2">
            <Input id="invite-url" readOnly value={created} className="font-mono text-sm" />
            <Button type="button" variant="outline" onClick={() => void copy(created)}>
              {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
              {copied ? t`Copied` : t`Copy`}
            </Button>
          </div>
        </div>
      )}
    </SettingsCard>
  )
}
