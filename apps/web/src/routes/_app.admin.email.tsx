import { t as tMacro } from "@lingui/core/macro"
import { useLingui } from "@lingui/react/macro"
import { useMutation, useQuery } from "@tanstack/react-query"
import { createFileRoute } from "@tanstack/react-router"
import { useState, type FormEvent } from "react"
import { Button } from "@audit/ui/button.tsx"
import { Send } from "lucide-react"
import { ErrorMessage, LoadingRows, PageHeader, SettingsCard } from "../components/feedback.tsx"
import { TextField } from "../components/form.tsx"
import { StatusBadge } from "../components/settings/parts.tsx"
import { callApi } from "@audit/web-core/api"
import { adminEmailQuery } from "@audit/web-core/queries"

export const Route = createFileRoute("/_app/admin/email")({
  staticData: { crumb: () => ({ label: tMacro`Email` }) },
  component: EmailPage,
})

function EmailPage() {
  const { t } = useLingui()
  const status = useQuery(adminEmailQuery)
  const [to, setTo] = useState("")

  const sendTest = useMutation({
    mutationFn: (recipient: string) =>
      callApi((api) => api.admin.emailTest({ payload: { to: recipient } })),
  })

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    sendTest.mutate(to.trim())
  }

  return (
    <>
      <PageHeader
        title={t`Email`}
        description={t`Outgoing email delivery for invitations and notifications.`}
      />
      {status.isPending ? (
        <LoadingRows rows={4} />
      ) : status.isError ? (
        <ErrorMessage error={status.error} onRetry={() => void status.refetch()} />
      ) : (
        <div className="space-y-6">
          <SettingsCard
            title={t`Delivery`}
            description={t`Configured on the server through environment settings.`}
          >
            <div className="flex flex-wrap items-center gap-3">
              {status.data.enabled ? (
                <StatusBadge tone="success">{t`Enabled`}</StatusBadge>
              ) : (
                <StatusBadge tone="neutral">{t`Not configured`}</StatusBadge>
              )}
              <p className="text-fg-muted">
                {status.data.enabled
                  ? t`Invites, password resets and notifications are sent by email.`
                  : t`Without it, invite and reset links are copied and sent by hand, and email notifications are off.`}
              </p>
            </div>
          </SettingsCard>
          <SettingsCard
            title={t`Send a test email`}
            description={t`Checks that the server can deliver mail to an address you choose.`}
            onSubmit={onSubmit}
            footerNote={
              sendTest.isSuccess
                ? t`Test email sent to ${sendTest.variables}.`
                : status.data.enabled
                  ? undefined
                  : t`Available once email is configured.`
            }
            footer={
              <Button
                type="submit"
                disabled={!status.data.enabled || to.trim() === "" || sendTest.isPending}
              >
                <Send aria-hidden="true" />
                {sendTest.isPending ? t`Sending…` : t`Send test email`}
              </Button>
            }
          >
            <TextField
              name="testRecipient"
              type="email"
              width="md"
              label={t`Recipient`}
              autoComplete="email"
              value={to}
              disabled={!status.data.enabled}
              onChange={(event) => setTo(event.currentTarget.value)}
            />
            {sendTest.error !== null && <ErrorMessage error={sendTest.error} />}
          </SettingsCard>
        </div>
      )}
    </>
  )
}
