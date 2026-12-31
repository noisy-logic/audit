import type { TeamId } from "@audit/domain/ids"
import { Badge } from "@audit/kit/badge"
import { Button } from "@audit/kit/button"
import { ConfirmDialog } from "@audit/kit/dialog"
import { FieldError, Input } from "@audit/kit/field"
import { MultiSelect, Select } from "@audit/kit/select"
import { SettingsRow, SettingsSection } from "@audit/kit/settings"
import { DataTable } from "@audit/kit/table"
import { holds } from "@audit/web-core/admin"
import { callApi } from "@audit/web-core/api"
import { formatDate } from "@audit/web-core/time"
import { invitesQuery, keys, sessionQuery, teamsQuery } from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import { createSignal, createUniqueId, Show } from "solid-js"
import { Allowed, applyChange, SettingsScreen, usePending } from "../settings/frame.tsx"
import { roleName, LinkField } from "./people-shared.tsx"

/** Invites: create one by email with a role, teams and projects; list and revoke them. */
export const AdminInvitesPage = () => {
  const queryClient = useQueryClient()
  const session = useQuery(() => sessionQuery)
  const invites = useQuery(() => invitesQuery)
  const teams = useQuery(() => teamsQuery)
  const emailId = createUniqueId()
  const [email, setEmail] = createSignal("")
  const [role, setRole] = createSignal<"member" | "guest">("member")
  const [teamIds, setTeamIds] = createSignal<Array<string>>([])
  const [days, setDays] = createSignal("7")
  const [created, setCreated] = createSignal<string>()
  const [error, setError] = createSignal<string>()
  const [emailError, setEmailError] = createSignal<string>()
  const [revoking, setRevoking] = createSignal<string | null>(null)
  const [pending, run] = usePending()
  const refresh = () => queryClient.invalidateQueries({ queryKey: keys.invites })
  const may = () =>
    holds(session.data ?? undefined, "invites.manage") ||
    holds(session.data ?? undefined, "invites.create")

  const create = (event: SubmitEvent) => {
    event.preventDefault()
    setError(undefined)
    setEmailError(undefined)
    const address = email().trim()
    // The address shape the server accepts (`Email`), said at the field instead of a browser bubble.
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
      setEmailError(
        address === ""
          ? t`Enter an email address.`
          : t`Enter a full email address, like name@example.com.`,
      )
      document.getElementById(emailId)?.focus()
      return
    }
    void run(async () => {
      try {
        const result = await callApi((api) =>
          api.invites.create({
            payload: {
              email: address,
              role: role(),
              teamIds: teamIds() as Array<TeamId>,
              expiresInHours: Number(days()) * 24,
            },
          }),
        )
        setCreated(result.url)
        setEmail("")
        setTeamIds([])
        await refresh()
      } catch {
        setError(t`Could not create the invite. Check the email address and try again.`)
      }
    })
  }

  const statusName = (status: string) =>
    status === "active"
      ? t`Active`
      : status === "used"
        ? t`Used`
        : status === "revoked"
          ? t`Revoked`
          : t`Expired`

  return (
    <Allowed when={may()} title={t`Invites`}>
      <SettingsScreen
        title={t`Invites`}
        description={t`Bring people in by email. Each invite is a link that works once.`}
      >
        <form noValidate onSubmit={create}>
          <SettingsSection
            title={t`New invite`}
            description={t`The link is shown here to copy; when email is set up it is mailed too.`}
            footer={
              <>
                <Show when={error()}>
                  <FieldError>{error()}</FieldError>
                </Show>
                <Button type="submit" variant="primary" loading={pending()}>
                  {t`Create invite`}
                </Button>
              </>
            }
          >
            <SettingsRow label={t`Email`} for={emailId}>
              <div class="flex w-full flex-col gap-1.5 sm:w-72">
                <Input
                  id={emailId}
                  type="email"
                  required
                  invalid={emailError() !== undefined}
                  aria-describedby={emailError() === undefined ? undefined : `${emailId}-error`}
                  value={email()}
                  onInput={(event) => setEmail(event.currentTarget.value)}
                />
                <Show when={emailError()}>
                  <FieldError id={`${emailId}-error`}>{emailError()}</FieldError>
                </Show>
              </div>
            </SettingsRow>
            <SettingsRow
              label={t`Role`}
              description={t`Guests see only the projects and channels they are added to.`}
            >
              <Select
                label={t`Role`}
                hideLabel
                class="sm:w-48"
                value={role()}
                options={[
                  { value: "member", label: t`Member` },
                  { value: "guest", label: t`Guest` },
                ]}
                onChange={(value) => setRole(value as "member" | "guest")}
              />
            </SettingsRow>
            <SettingsRow label={t`Teams`} description={t`Optional.`}>
              <MultiSelect
                label={t`Teams`}
                hideLabel
                placeholder={t`No team`}
                class="sm:w-72"
                value={teamIds()}
                options={(teams.data ?? []).map((team) => ({ value: team.id, label: team.name }))}
                onChange={setTeamIds}
              />
            </SettingsRow>
            <SettingsRow label={t`Expires after`}>
              <Select
                label={t`Expires after`}
                hideLabel
                class="sm:w-48"
                value={days()}
                options={[
                  { value: "1", label: t`1 day` },
                  { value: "7", label: t`7 days` },
                  { value: "30", label: t`30 days` },
                  { value: "90", label: t`90 days` },
                ]}
                onChange={setDays}
              />
            </SettingsRow>
            <Show when={created()}>
              {(url) => (
                <div class="px-4 py-3">
                  <LinkField url={url()} label={t`Invite link`} focus />
                </div>
              )}
            </Show>
          </SettingsSection>
        </form>
        <SettingsSection title={t`Sent invites`} description={t`Revoking stops the link at once.`}>
          <DataTable
            label={t`Invites`}
            rows={invites.isPending ? undefined : (invites.data ?? [])}
            rowId={(invite) => invite.id}
            rowLabel={(invite) => invite.email ?? t`Invite`}
            phone="stack"
            empty={<p class="px-4 py-3 text-sm text-fg-subtle">{t`No invites yet.`}</p>}
            columns={[
              { id: "email", header: t`Email`, cell: (invite) => invite.email ?? "—" },
              {
                id: "role",
                header: t`Role`,
                width: "w-24",
                phone: "labelled",
                cell: (invite) => roleName(invite.role),
              },
              {
                id: "status",
                header: t`Status`,
                width: "w-28",
                phone: "labelled",
                cell: (invite) => (
                  <Badge tone={invite.status === "active" ? "success" : "neutral"}>
                    {statusName(invite.status)}
                  </Badge>
                ),
              },
              {
                id: "expires",
                header: t`Expires`,
                width: "w-32",
                phone: "labelled",
                from: "lg",
                // A used or revoked link expires no more.
                cell: (invite) =>
                  invite.status === "used" || invite.status === "revoked" ? (
                    "—"
                  ) : (
                    <span class="whitespace-nowrap">{formatDate(invite.expiresAt)}</span>
                  ),
              },
            ]}
            rowMenu={(invite) =>
              invite.status === "active"
                ? [{ label: t`Revoke`, danger: true, onSelect: () => setRevoking(invite.id) }]
                : []
            }
          />
        </SettingsSection>
        <ConfirmDialog
          open={revoking() !== null}
          onOpenChange={(open) => {
            if (!open) setRevoking(null)
          }}
          title={t`Revoke this invite?`}
          description={t`Its link stops working. Nobody who already joined is removed.`}
          confirmLabel={t`Revoke invite`}
          danger
          onConfirm={async () => {
            const id = revoking()
            if (id !== null)
              await applyChange(
                () =>
                  callApi((api) => api.invites.revoke({ params: { inviteId: id as never } })).then(
                    refresh,
                  ),
                t`Invite revoked`,
              )
            setRevoking(null)
          }}
        />
      </SettingsScreen>
    </Allowed>
  )
}
