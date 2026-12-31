import { Button } from "@audit/kit/button"
import { MetricGroup, MetricTile } from "@audit/kit/metric"
import { DefinitionList, SettingsRow, SettingsSection } from "@audit/kit/settings"
import { Skeleton } from "@audit/kit/skeleton"
import { holds } from "@audit/web-core/admin"
import { callApi } from "@audit/web-core/api"
import { formatBytes } from "@audit/web-core/format"
import { i18n } from "@audit/web-core/i18n"
import { adminOverviewQuery, sessionQuery } from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import ShieldCheck from "lucide-solid/icons/shield-check"
import { createSignal, Show } from "solid-js"
import { Allowed, LoadFailed, SettingsScreen, usePending } from "../settings/frame.tsx"

/** The overview: the workspace's numbers at a glance, and the trail's integrity. */
export const AdminOverviewPage = () => {
  const session = useQuery(() => sessionQuery)
  const overview = useQuery(() => ({
    ...adminOverviewQuery,
    enabled: holds(session.data ?? undefined, "workspace.settings"),
  }))
  const [verify, setVerify] = createSignal<string>()
  const [pending, run] = usePending()

  const check = () =>
    run(async () => {
      try {
        const result = await callApi((api) => api.trail.verify())
        setVerify(
          result.ok
            ? t`No changes found in ${i18n.number(result.checked ?? 0)} entries`
            : t`Entry ${result.firstBrokenPos ?? "?"} was changed after it was written`,
        )
      } catch {
        setVerify(t`Could not verify the trail. Try again.`)
      }
    })

  return (
    <Allowed when={holds(session.data ?? undefined, "workspace.settings")} title={t`Overview`}>
      <SettingsScreen title={t`Overview`} description={t`The workspace at a glance.`}>
        <Show
          when={!overview.isError}
          fallback={<LoadFailed onRetry={() => void overview.refetch()} />}
        >
          <Show when={overview.data} fallback={<Skeleton class="h-32 w-full rounded-lg" />}>
            {(data) => (
              <>
                <MetricGroup>
                  <MetricTile label={t`Members`} value={String(data().members)} />
                  <MetricTile
                    label={t`Owners and admins`}
                    value={String(data().owners + data().admins)}
                  />
                  <MetricTile label={t`Pending invites`} value={String(data().pendingInvites)} />
                  <MetricTile
                    label={t`Storage used`}
                    value={formatBytes(i18n.locale, data().storage.usedBytes)}
                    unit={t`of ${formatBytes(i18n.locale, data().storage.quotaBytes)}`}
                  />
                </MetricGroup>
                <SettingsSection
                  title={t`Status`}
                  description={t`How the workspace is set up today.`}
                >
                  <div class="px-4 py-3">
                    <DefinitionList
                      items={[
                        {
                          term: t`Email`,
                          value: data().emailEnabled ? t`Enabled` : t`Not configured`,
                        },
                        {
                          term: t`Sign-up`,
                          value:
                            data().signupPolicy.mode === "closed"
                              ? t`By invitation only`
                              : t`Open to ${data().signupPolicy.domains.join(", ")}`,
                        },
                        {
                          term: t`Upload limit`,
                          value: formatBytes(i18n.locale, data().storage.uploadLimitBytes),
                        },
                        {
                          term: t`Version`,
                          value: `${data().version}${data().gitSha === null ? "" : ` (${data().gitSha!.slice(0, 7)})`}`,
                        },
                      ]}
                    />
                  </div>
                </SettingsSection>
                <SettingsSection
                  title={t`Audit log`}
                  description={t`${new Intl.NumberFormat(i18n.locale).format(data().trailEvents)} events recorded. Each links to the one before, so a changed entry shows.`}
                >
                  <SettingsRow label={t`Integrity`} description={verify()}>
                    <Button icon={ShieldCheck} loading={pending()} onClick={() => void check()}>
                      {t`Verify integrity`}
                    </Button>
                  </SettingsRow>
                </SettingsSection>
              </>
            )}
          </Show>
        </Show>
      </SettingsScreen>
    </Allowed>
  )
}
