import { t as tMacro } from "@lingui/core/macro"
import { Plural, Trans, useLingui } from "@lingui/react/macro"
import { useMutation, useQuery } from "@tanstack/react-query"
import { createFileRoute, Link } from "@tanstack/react-router"
import { Button } from "@audit/ui/button.tsx"
import { Skeleton } from "@audit/ui/skeleton.tsx"
import {
  ChevronRight,
  CircleAlert,
  CircleCheck,
  HardDrive,
  Info,
  ScrollText,
  ShieldAlert,
  ShieldCheck,
  UserPlus,
  Users,
  type LucideIcon,
} from "lucide-react"
import { cloneElement, type ReactElement, type ReactNode } from "react"
import { ErrorMessage, PageHeader } from "../components/feedback.tsx"
import { SummaryRow } from "../components/settings/parts.tsx"
import { callApi } from "@audit/web-core/api"
import { formatBytes } from "@audit/web-core/format"
import { adminOverviewQuery, membersQuery, workspaceQuery } from "@audit/web-core/queries"

export const Route = createFileRoute("/_app/admin/")({
  staticData: { crumb: () => ({ label: tMacro`Overview` }) },
  component: OverviewPage,
})

/** Storage above this share of the quota is flagged. */
const STORAGE_WARNING = 0.8

interface Attention {
  readonly id: string
  readonly tone: "warning" | "info"
  readonly title: ReactNode
  readonly detail: string
  /** Where it is fixed, as a `Link` without children. */
  readonly link: ReactElement<{ className?: string; children?: ReactNode }>
  readonly action: string
}

function OverviewPage() {
  const { t, i18n } = useLingui()
  const overview = useQuery(adminOverviewQuery)
  const members = useQuery(membersQuery)
  const workspace = useQuery(workspaceQuery)
  const signups = useQuery({
    queryKey: ["admin", "signups"],
    queryFn: () => callApi((api) => api.admin.pendingSignups()),
  })
  const verify = useMutation({
    mutationFn: () => callApi((api) => api.trail.verify()),
  })

  if (overview.isError) {
    return (
      <>
        <PageHeader title={t`Overview`} description={t`Workspace health at a glance.`} />
        <ErrorMessage error={overview.error} onRetry={() => void overview.refetch()} />
      </>
    )
  }

  const data = overview.data
  const storageShare =
    data === undefined || data.storage.quotaBytes === 0
      ? 0
      : data.storage.usedBytes / data.storage.quotaBytes
  const withoutTwoFactor = (members.data ?? []).filter(
    (member) => member.deactivatedAt === null && !member.twoFactorEnabled,
  ).length
  const policy = workspace.data?.settings.twoFactorPolicy

  const attention: Attention[] =
    data === undefined
      ? []
      : [
          ...((signups.data?.length ?? 0) > 0
            ? [
                {
                  id: "signups",
                  tone: "warning" as const,
                  title: (
                    <Plural
                      value={signups.data?.length ?? 0}
                      one="# sign-up request is waiting"
                      other="# sign-up requests are waiting"
                    />
                  ),
                  detail: t`They cannot sign in until an admin approves them.`,
                  link: <Link to="/admin/members" />,
                  action: t`Review requests`,
                },
              ]
            : []),
          ...(data.emailEnabled
            ? []
            : [
                {
                  id: "email",
                  tone: "info" as const,
                  title: t`Email is not configured`,
                  detail: t`Invites and password resets must be copied and sent by hand.`,
                  link: <Link to="/admin/email" />,
                  action: t`Check email`,
                },
              ]),
          ...(storageShare >= STORAGE_WARNING
            ? [
                {
                  id: "storage",
                  tone: "warning" as const,
                  title: t`Storage is ${Math.round(storageShare * 100)}% full`,
                  detail: t`Uploads fail once the quota is reached.`,
                  link: <Link to="/admin/storage" />,
                  action: t`Review storage`,
                },
              ]
            : []),
          ...(data.storage.orphanedFiles > 0
            ? [
                {
                  id: "orphans",
                  tone: "info" as const,
                  title: (
                    <Plural
                      value={data.storage.orphanedFiles}
                      one="# orphaned file can be removed"
                      other="# orphaned files can be removed"
                    />
                  ),
                  detail: t`They are not linked to anything any more.`,
                  link: <Link to="/admin/storage" />,
                  action: t`Clean up`,
                },
              ]
            : []),
          ...(withoutTwoFactor > 0 && policy !== undefined
            ? [
                {
                  id: "two-factor",
                  tone: policy === "everyone" ? ("warning" as const) : ("info" as const),
                  title: (
                    <Plural
                      value={withoutTwoFactor}
                      one="# active member has no two-factor"
                      other="# active members have no two-factor"
                    />
                  ),
                  detail:
                    policy === "everyone"
                      ? t`The workspace requires it; they are asked to set it up when they sign in.`
                      : t`Two-factor is optional in this workspace.`,
                  link: (
                    <Link to="/admin/members" search={{ twoFactor: "off", status: "active" }} />
                  ),
                  action: t`See who`,
                },
              ]
            : []),
          ...(data.breachedPasswordCheck
            ? []
            : [
                {
                  id: "breached",
                  tone: "info" as const,
                  title: t`Breached-password check is off`,
                  detail: t`New passwords are not checked against known breaches.`,
                  link: <Link to="/admin/security" />,
                  action: t`Open security`,
                },
              ]),
        ]

  const signupLabel =
    data === undefined
      ? ""
      : data.signupPolicy.mode === "closed"
        ? t`Closed, invite only`
        : t`Allowed domains: ${data.signupPolicy.domains.join(", ")}`

  return (
    <>
      <PageHeader title={t`Overview`} description={t`Workspace health at a glance.`} />
      <div className="space-y-6">
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
          <StatCard
            icon={Users}
            label={t`Members`}
            link={<Link to="/admin/members" />}
            value={data?.members}
            detail={
              data === undefined ? undefined : t`Owners ${data.owners} · Admins ${data.admins}`
            }
          />
          <StatCard
            icon={UserPlus}
            label={t`Pending invites`}
            link={<Link to="/admin/invites" search={{ status: "active" }} />}
            value={data?.pendingInvites}
            detail={t`Links not used yet`}
          />
          <StatCard
            icon={HardDrive}
            label={t`Storage`}
            link={<Link to="/admin/storage" />}
            value={
              data === undefined ? undefined : formatBytes(i18n.locale, data.storage.usedBytes)
            }
            detail={
              data === undefined
                ? undefined
                : t`of ${formatBytes(i18n.locale, data.storage.quotaBytes)}`
            }
            meter={data === undefined ? undefined : storageShare}
          />
          <StatCard
            icon={ScrollText}
            label={t`Audit events`}
            link={<Link to="/admin/audit" />}
            value={data?.trailEvents}
            detail={t`Recorded changes`}
          />
        </div>

        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <section
            aria-labelledby="needs-attention"
            className="rounded-lg border border-hairline bg-surface"
          >
            <h2
              id="needs-attention"
              className="border-b border-hairline px-4 py-3 font-semibold text-fg-strong"
            >
              <Trans>Needs attention</Trans>
            </h2>
            {data === undefined ? (
              <div className="space-y-3 p-4" aria-busy="true">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
              </div>
            ) : attention.length === 0 ? (
              <p className="flex items-center gap-2 p-4 text-fg-muted">
                <CircleCheck aria-hidden="true" className="size-4 text-success" />
                <Trans>Nothing needs your attention.</Trans>
              </p>
            ) : (
              <ul className="divide-y divide-hairline">
                {attention.map((item) => (
                  <li key={item.id}>
                    {cloneElement(item.link, {
                      className:
                        "group flex items-start gap-3 px-4 py-3 hover:bg-tint/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus",
                      children: (
                        <>
                          {item.tone === "warning" ? (
                            <CircleAlert
                              aria-hidden="true"
                              className="mt-0.5 size-4 shrink-0 text-warning"
                            />
                          ) : (
                            <Info
                              aria-hidden="true"
                              className="mt-0.5 size-4 shrink-0 text-fg-muted"
                            />
                          )}
                          <span className="min-w-0 flex-1">
                            <span className="block font-medium text-fg-strong">{item.title}</span>
                            <span className="block text-fg-muted">{item.detail}</span>
                          </span>
                          <span className="hidden shrink-0 items-center gap-1 self-center text-sm text-link group-hover:underline sm:inline-flex">
                            {item.action}
                            <ChevronRight aria-hidden="true" className="size-4" />
                          </span>
                        </>
                      ),
                    })}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <div className="space-y-6">
            <section
              aria-labelledby="workspace-summary"
              className="rounded-lg border border-hairline bg-surface"
            >
              <h2
                id="workspace-summary"
                className="border-b border-hairline px-4 py-3 font-semibold text-fg-strong"
              >
                <Trans>Workspace</Trans>
              </h2>
              {data === undefined ? (
                <div className="space-y-3 p-4" aria-busy="true">
                  <Skeleton className="h-5 w-full" />
                  <Skeleton className="h-5 w-full" />
                  <Skeleton className="h-5 w-full" />
                </div>
              ) : (
                <dl className="divide-y divide-hairline px-4">
                  <SummaryRow label={t`Version`}>
                    {data.version}
                    <span className="ms-2 font-mono text-sm font-normal text-fg-muted">
                      {data.gitSha?.slice(0, 7) ?? t`Unknown build`}
                    </span>
                  </SummaryRow>
                  <SummaryRow label={t`Email`}>
                    <StateText ok={data.emailEnabled}>
                      {data.emailEnabled ? t`Configured` : t`Not configured`}
                    </StateText>
                  </SummaryRow>
                  <SummaryRow label={t`Sign-up`}>{signupLabel}</SummaryRow>
                  <SummaryRow label={t`Breached-password check`}>
                    <StateText ok={data.breachedPasswordCheck}>
                      {data.breachedPasswordCheck ? t`On` : t`Off`}
                    </StateText>
                  </SummaryRow>
                  <SummaryRow label={t`Upload limit`}>
                    {formatBytes(i18n.locale, data.storage.uploadLimitBytes)}
                  </SummaryRow>
                </dl>
              )}
            </section>

            <section
              aria-labelledby="integrity"
              className="space-y-3 rounded-lg border border-hairline bg-surface p-4"
            >
              <div className="space-y-1">
                <h2 id="integrity" className="font-semibold text-fg-strong">
                  <Trans>Audit log integrity</Trans>
                </h2>
                <p className="text-fg-muted">
                  <Trans>Checks that no recorded event was changed or removed.</Trans>
                </p>
              </div>
              {verify.data !== undefined && (
                <output className="flex items-center gap-2 font-medium">
                  {verify.data.ok ? (
                    <ShieldCheck aria-hidden="true" className="size-4 text-success" />
                  ) : (
                    <ShieldAlert aria-hidden="true" className="size-4 text-danger" />
                  )}
                  {verify.data.ok ? (
                    verify.data.checked === null ? (
                      <Trans>Chain intact</Trans>
                    ) : (
                      <Trans>Chain intact ({verify.data.checked} checked)</Trans>
                    )
                  ) : (
                    <Trans>Chain broken at sequence {verify.data.firstBrokenPos ?? "?"}</Trans>
                  )}
                </output>
              )}
              {verify.error !== null && <ErrorMessage error={verify.error} />}
              <Button variant="outline" onClick={() => verify.mutate()} disabled={verify.isPending}>
                <ShieldCheck aria-hidden="true" />
                {verify.isPending ? t`Verifying…` : t`Verify integrity`}
              </Button>
            </section>
          </div>
        </div>
      </div>
    </>
  )
}

function StateText({ ok, children }: { readonly ok: boolean; readonly children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      {ok ? (
        <CircleCheck aria-hidden="true" className="size-4 text-success" />
      ) : (
        <CircleAlert aria-hidden="true" className="size-4 text-fg-muted" />
      )}
      {children}
    </span>
  )
}

/** A count that links to the page where it can be acted on. */
function StatCard({
  icon: Icon,
  label,
  value,
  detail,
  link,
  meter,
}: {
  readonly icon: LucideIcon
  readonly label: string
  readonly value: ReactNode | undefined
  readonly detail: string | undefined
  readonly link: ReactElement<{ className?: string; children?: ReactNode }>
  /** A 0–1 share drawn as a bar, e.g. storage used. */
  readonly meter?: number | undefined
}) {
  return cloneElement(link, {
    className:
      "group flex flex-col gap-2 rounded-lg border border-hairline bg-surface p-4 hover:border-line focus-visible:outline-2 focus-visible:outline-focus",
    children: (
      <>
        <span className="flex items-center justify-between gap-2 text-fg-muted">
          <span className="inline-flex items-center gap-2">
            <Icon aria-hidden="true" className="size-4" />
            {label}
          </span>
          <ChevronRight
            aria-hidden="true"
            className="size-4 opacity-0 transition-opacity group-hover:opacity-100 motion-reduce:transition-none"
          />
        </span>
        {value === undefined ? (
          <Skeleton className="h-8 w-20" />
        ) : (
          <span className="text-2xl/8 font-semibold text-fg-strong tabular-nums">{value}</span>
        )}
        {meter !== undefined && (
          <span aria-hidden="true" className="block h-1.5 overflow-hidden rounded-full bg-recessed">
            <span
              className={`block h-full rounded-full ${meter >= STORAGE_WARNING ? "bg-warning" : "bg-accent"}`}
              style={{ width: `${Math.min(100, Math.round(meter * 100))}%` }}
            />
          </span>
        )}
        <span className="min-h-5 text-sm text-fg-muted">{detail}</span>
      </>
    ),
  })
}
