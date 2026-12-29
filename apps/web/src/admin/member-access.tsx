/**
 * One person's access as an admin reviews it, opened from their row: what they may do and where it
 * comes from, the sign-ins linked to their account (linked by hand for someone a new provider could
 * not match, confirmed, removed), and the components acting on their behalf.
 */
import type { Member } from "@audit/domain/identity/schema"
import type { IdentityLink } from "@audit/domain/auth/schema"
import type { UserId } from "@audit/domain/ids"
import { Badge } from "@audit/kit/badge"
import { Button } from "@audit/kit/button"
import { ConfirmDialog, Dialog } from "@audit/kit/dialog"
import { Input } from "@audit/kit/field"
import { SkeletonText } from "@audit/kit/skeleton"
import { holds, permissionsQuery } from "@audit/web-core/admin"
import { callApi } from "@audit/web-core/api"
import { localized } from "@audit/web-core/extensions/text"
import { i18n } from "@audit/web-core/i18n"
import { projectsQuery, sessionQuery } from "@audit/web-core/queries"
import { withProof } from "@audit/web-core/reauth"
import { formatDateTime } from "@audit/web-core/time"
import { t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import { createSignal, createUniqueId, For, Show, type JSX } from "solid-js"
import { applyChange } from "../settings/frame.tsx"
import { signInName } from "../settings/sign-in-name.ts"

const keys = {
  effective: (userId: string) => ["admin", "member", userId, "permissions"] as const,
  links: (userId: string) => ["admin", "member", userId, "identities"] as const,
  delegations: (userId: string) => ["admin", "member", userId, "delegations"] as const,
}

const Part = (props: { title: string; description: string; children: JSX.Element }) => (
  <section class="flex flex-col gap-2">
    <div>
      <h3 class="text-sm font-medium text-fg-strong">{props.title}</h3>
      <p class="text-sm text-fg-subtle">{props.description}</p>
    </div>
    {props.children}
  </section>
)

const linkedBy = (link: IdentityLink) => {
  switch (link.linkedBy) {
    case "setup":
      return t`When the workspace was set up`
    case "invite":
      return t`From an invite`
    case "verified_email":
      return t`By verified email`
    case "admin":
      return t`By an admin`
    case "switch":
      return t`When the sign-in provider changed`
    case "migration":
      return t`During an upgrade`
    case "cli":
      return t`On the server`
    case "reset":
      return t`With a password reset`
  }
}

/** What the person may do across the workspace and in which projects. */
const Permissions = (props: { userId: UserId }) => {
  const effective = useQuery(() => ({
    queryKey: keys.effective(props.userId),
    queryFn: () => callApi((api) => api.roles.effective({ params: { userId: props.userId } })),
  }))
  const catalog = useQuery(() => permissionsQuery)
  const projects = useQuery(() => projectsQuery)
  const title = (id: string) => {
    const found = catalog.data?.find((permission) => permission.id === id)
    return found === undefined ? id : localized(found.title, i18n.locale)
  }
  const where = (projectId: string | null) =>
    projectId === null
      ? t`Whole workspace`
      : (projects.data?.find((project) => project.id === projectId)?.name ?? t`Private project`)
  return (
    <Part
      title={t`What they may do`}
      description={t`Their role's defaults and every role given to them or their teams.`}
    >
      <Show when={effective.data} fallback={<SkeletonText lines={3} />}>
        {(data) => (
          <ul aria-label={t`Permissions`} class="flex flex-col">
            <For each={data().permissions}>
              {(entry) => (
                <li class="flex min-h-8 items-center justify-between gap-3 text-sm">
                  <span class="min-w-0 truncate">{title(entry.permission)}</span>
                  <span class="shrink-0 text-fg-subtle" dir="auto">
                    {where(entry.projectId)}
                  </span>
                </li>
              )}
            </For>
          </ul>
        )}
      </Show>
    </Part>
  )
}

/** The sign-ins that lead to the account, and linking one by hand. */
const SignIns = (props: { member: Member; owner: boolean }) => {
  const queryClient = useQueryClient()
  const userId = () => props.member.userId as UserId
  const links = useQuery(() => ({
    queryKey: keys.links(userId()),
    queryFn: () => callApi((api) => api.identityLinks.list({ params: { userId: userId() } })),
  }))
  const refresh = () => queryClient.invalidateQueries({ queryKey: keys.links(userId()) })
  const [adding, setAdding] = createSignal(false)
  const [removing, setRemoving] = createSignal<IdentityLink>()
  // The server refuses to remove an account's last sign-in that works: deactivating shuts out.
  const removable = (entry: IdentityLink) =>
    (links.data ?? []).some((other) => other.id !== entry.id && other.confirmedAt !== null)
  const remove = (entry: IdentityLink) =>
    applyChange(
      () =>
        proved((headers) =>
          callApi(
            (api) =>
              api.identityLinks.unlink({
                params: { userId: userId(), linkId: entry.id as never },
              }),
            undefined,
            headers,
          ),
        ).then(refresh),
      t`Sign-in removed`,
    )
  const [provider, setProvider] = createSignal("")
  const [issuer, setIssuer] = createSignal("")
  const [subject, setSubject] = createSignal("")
  const ids = { provider: createUniqueId(), issuer: createUniqueId(), subject: createUniqueId() }
  let linkButton: HTMLButtonElement | undefined
  let rows: HTMLUListElement | undefined
  // The form takes the focus on its first field as it opens; closed, it gives it back to "Link a
  // sign-in". Both once drawn: the control is not there in this update.
  const open = () => {
    setAdding(true)
    requestAnimationFrame(() => document.getElementById(ids.provider)?.focus())
  }
  const close = () => {
    setAdding(false)
    requestAnimationFrame(() => linkButton?.focus())
  }
  const proved = <A,>(request: (headers: Record<string, string>) => Promise<A>) =>
    withProof("identity.link", request)
  const link = (event: SubmitEvent) => {
    event.preventDefault()
    const before = new Set((links.data ?? []).map((entry) => entry.id))
    void applyChange(
      () =>
        proved((headers) =>
          callApi(
            (api) =>
              api.identityLinks.link({
                params: { userId: userId() },
                payload: {
                  provider: provider().trim() as never,
                  issuer: issuer().trim(),
                  subject: subject().trim(),
                },
              }),
            undefined,
            headers,
          ),
        ).then(refresh),
      t`Sign-in linked. It works once ${props.member.displayName} or the owner confirms it.`,
    ).then((linked) => {
      if (!linked) return
      setAdding(false)
      // The new sign-in's row takes the focus, after "Confirm it is you" too.
      requestAnimationFrame(() => {
        const row = [...(rows?.querySelectorAll<HTMLElement>("li[data-link-id]") ?? [])].find(
          (item) => !before.has(item.dataset["linkId"] ?? ""),
        )
        ;(row ?? linkButton)?.focus()
      })
    })
  }
  return (
    <Part
      title={t`Sign-ins`}
      description={t`The accounts at sign-in providers that open this account. A link made by an admin works once the person or the owner confirms it.`}
    >
      <Show when={links.data} fallback={<SkeletonText lines={2} />}>
        {(list) => (
          <Show
            when={list().length > 0}
            fallback={<p class="text-sm text-fg-subtle">{t`No sign-in is linked.`}</p>}
          >
            <ul
              ref={(element) => (rows = element)}
              aria-label={t`Sign-ins`}
              class="@container flex flex-col divide-y divide-hairline"
            >
              <For each={list()}>
                {(entry) => (
                  // Text above, buttons below at the start in a narrow dialog, beside it wider:
                  // the same in every row, so a Remove is never taken for the next row's.
                  <li
                    data-link-id={entry.id}
                    tabIndex={-1}
                    class="flex min-h-11 flex-col gap-2 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-focus @dialog-sm:flex-row @dialog-sm:items-center @dialog-sm:justify-between @dialog-sm:gap-3"
                  >
                    <span class="flex min-w-0 flex-col">
                      <span class="flex items-center gap-2">
                        <span class="font-medium text-fg-strong">{signInName(entry.provider)}</span>
                        <Show when={entry.confirmedAt === null}>
                          <Badge tone="warning">{t`Not confirmed`}</Badge>
                        </Show>
                      </span>
                      {/* The built-in sign-in is the email and password: its own issuer and id
                          say nothing more. */}
                      <Show when={entry.provider !== "builtin"}>
                        <span class="truncate text-fg-subtle" dir="ltr">
                          {entry.issuer} · {entry.subject}
                        </span>
                      </Show>
                      <span class="text-fg-subtle">
                        {linkedBy(entry)} · {formatDateTime(entry.createdAt)}
                      </span>
                    </span>
                    <span class="flex shrink-0 gap-1">
                      <Show when={entry.confirmedAt === null && props.owner}>
                        <Button
                          size="sm"
                          onClick={() =>
                            void applyChange(
                              () =>
                                proved((headers) =>
                                  callApi(
                                    (api) =>
                                      api.identityLinks.confirm({
                                        params: { userId: userId(), linkId: entry.id as never },
                                      }),
                                    undefined,
                                    headers,
                                  ),
                                ).then(refresh),
                              t`Sign-in confirmed`,
                            )
                          }
                        >
                          {t`Confirm`}
                        </Button>
                      </Show>
                      <Show
                        when={removable(entry)}
                        fallback={
                          <span class="text-fg-subtle">
                            {t`Their only sign-in. To shut them out, deactivate them.`}
                          </span>
                        }
                      >
                        <Button
                          size="sm"
                          variant="ghost"
                          class="text-danger"
                          aria-label={t`Remove ${signInName(entry.provider)}`}
                          onClick={() => setRemoving(entry)}
                        >
                          {t`Remove`}
                        </Button>
                      </Show>
                    </span>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        )}
      </Show>
      <ConfirmDialog
        open={removing() !== undefined}
        onOpenChange={(open) => {
          if (!open) setRemoving(undefined)
        }}
        title={t`Remove this sign-in?`}
        description={(() => {
          const name = props.member.displayName
          const provider = removing()?.provider ?? ""
          return provider === "builtin"
            ? t`${name} can no longer sign in with their email and password. Their password, passkeys and second factor are deleted, and their sessions end.`
            : t`${name} can no longer sign in through ${provider}, and their sessions end.`
        })()}
        confirmLabel={t`Remove sign-in`}
        danger
        onConfirm={async () => {
          const entry = removing()
          if (entry !== undefined) await remove(entry)
        }}
      />
      <Show
        when={adding()}
        fallback={
          <Button
            ref={(element: HTMLButtonElement) => (linkButton = element)}
            size="sm"
            class="self-start"
            onClick={open}
          >
            {t`Link a sign-in`}
          </Button>
        }
      >
        <form class="flex flex-col gap-3 rounded-lg bg-tint p-3" onSubmit={link}>
          <For
            each={[
              {
                id: ids.provider,
                label: t`Provider`,
                help: t`As the sign-in settings name it, like oidc.`,
                value: provider,
                set: setProvider,
              },
              {
                id: ids.issuer,
                label: t`Issuer`,
                help: t`The provider's issuer address.`,
                value: issuer,
                set: setIssuer,
              },
              {
                id: ids.subject,
                label: t`Subject`,
                help: t`The person's id at the provider, as its refusal names it.`,
                value: subject,
                set: setSubject,
              },
            ]}
          >
            {(field) => (
              <div class="flex flex-col gap-1">
                <label for={field.id} class="text-sm font-medium text-fg-strong">
                  {field.label}
                </label>
                <Input
                  id={field.id}
                  dir="ltr"
                  required
                  maxLength={512}
                  value={field.value()}
                  onInput={(event) => field.set(event.currentTarget.value)}
                />
                <span class="text-sm text-fg-subtle">{field.help}</span>
              </div>
            )}
          </For>
          <div class="flex justify-end gap-2">
            <Button type="button" onClick={close}>
              {t`Cancel`}
            </Button>
            <Button type="submit" variant="primary">
              {t`Link`}
            </Button>
          </div>
        </form>
      </Show>
    </Part>
  )
}

/** The components the person let act for them in background work. */
const OnBehalf = (props: { userId: UserId }) => {
  const queryClient = useQueryClient()
  const delegations = useQuery(() => ({
    queryKey: keys.delegations(props.userId),
    queryFn: () => callApi((api) => api.delegationsAdmin.list({ query: { userId: props.userId } })),
  }))
  const active = () => (delegations.data ?? []).filter((entry) => entry.revokedAt === null)
  return (
    <Part
      title={t`Acting on their behalf`}
      description={t`Components this person let work for them, such as syncing their calendar.`}
    >
      <Show when={delegations.data} fallback={<SkeletonText lines={1} />}>
        <Show
          when={active().length > 0}
          fallback={<p class="text-sm text-fg-subtle">{t`No component acts for them.`}</p>}
        >
          <ul aria-label={t`Acting on their behalf`} class="flex flex-col">
            <For each={active()}>
              {(entry) => (
                <li class="flex min-h-11 items-center justify-between gap-3 text-sm">
                  <span class="flex min-w-0 flex-col">
                    <span class="font-medium text-fg-strong">{entry.componentId}</span>
                    <span class="truncate text-fg-subtle" dir="auto">
                      {entry.purpose}
                    </span>
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    class="text-danger"
                    onClick={() =>
                      void applyChange(
                        () =>
                          callApi((api) =>
                            api.delegationsAdmin.revoke({
                              params: { delegationId: entry.id as never },
                            }),
                          ).then(() =>
                            queryClient.invalidateQueries({
                              queryKey: keys.delegations(props.userId),
                            }),
                          ),
                        t`Stopped acting on their behalf`,
                      )
                    }
                  >
                    {t`Revoke`}
                  </Button>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </Show>
    </Part>
  )
}

const MemberAccess = (props: { member: Member; open: boolean; onClose: () => void }) => {
  const session = useQuery(() => ({ ...sessionQuery, enabled: false }))
  const me = () => session.data ?? undefined
  const userId = () => props.member.userId as UserId
  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onClose()
      }}
      title={t`Access and sign-in of ${props.member.displayName}`}
      size="lg"
      startOnTitle
    >
      <div class="flex flex-col gap-6">
        <Show when={holds(me(), "roles.manage")}>
          <Permissions userId={userId()} />
        </Show>
        <SignIns member={props.member} owner={me()?.role === "owner"} />
        <OnBehalf userId={userId()} />
      </div>
    </Dialog>
  )
}

export default MemberAccess
