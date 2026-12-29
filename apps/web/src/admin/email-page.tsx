import { Badge } from "@audit/kit/badge"
import { Button } from "@audit/kit/button"
import { Input } from "@audit/kit/field"
import { SettingsRow, SettingsSection } from "@audit/kit/settings"
import { Skeleton } from "@audit/kit/skeleton"
import { holds } from "@audit/web-core/admin"
import { callApi } from "@audit/web-core/api"
import { adminEmailQuery, sessionQuery } from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import Send from "lucide-solid/icons/send"
import { createSignal, createUniqueId, Show } from "solid-js"
import { Allowed, applyChange, SettingsScreen, usePending } from "../settings/frame.tsx"

/** Email: whether the server can send mail, and a test message to check it. */
export const AdminEmailPage = () => {
  const session = useQuery(() => sessionQuery)
  const status = useQuery(() => adminEmailQuery)
  const toId = createUniqueId()
  const [to, setTo] = createSignal("")
  const [pending, run] = usePending()

  return (
    <Allowed when={holds(session.data ?? undefined, "workspace.settings")} title={t`Email`}>
      <SettingsScreen
        title={t`Email`}
        description={t`Mail delivery for invites, password resets and notifications.`}
      >
        <SettingsSection
          title={t`Delivery`}
          description={t`Configured on the server through environment settings.`}
        >
          <SettingsRow label={t`Status`}>
            <Show when={status.data} fallback={<Skeleton class="h-5 w-24" />}>
              {(data) => (
                <Badge tone={data().enabled ? "success" : "warning"} dot>
                  {data().enabled ? t`Enabled` : t`Not configured`}
                </Badge>
              )}
            </Show>
          </SettingsRow>
        </SettingsSection>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            void run(() =>
              applyChange(
                () => callApi((api) => api.admin.emailTest({ payload: { to: to().trim() } })),
                t`Test email sent to ${to().trim()}`,
              ),
            )
          }}
        >
          <SettingsSection
            title={t`Send a test email`}
            description={t`Checks that the server can deliver mail to an address you choose.`}
            footer={
              <Button
                type="submit"
                variant="primary"
                icon={Send}
                disabled={status.data?.enabled !== true}
                loading={pending()}
              >
                {t`Send test email`}
              </Button>
            }
          >
            <SettingsRow label={t`Recipient`} for={toId}>
              <Input
                id={toId}
                type="email"
                required
                class="sm:w-72"
                value={to()}
                onInput={(event) => setTo(event.currentTarget.value)}
              />
            </SettingsRow>
          </SettingsSection>
        </form>
      </SettingsScreen>
    </Allowed>
  )
}
