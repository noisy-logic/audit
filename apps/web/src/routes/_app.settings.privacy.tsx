import { t as tMacro } from "@lingui/core/macro"
import { Trans, useLingui } from "@lingui/react/macro"
import { useMutation } from "@tanstack/react-query"
import { createFileRoute } from "@tanstack/react-router"
import { Button } from "@audit/ui/button.tsx"
import { Download } from "lucide-react"
import { ErrorMessage, PageHeader, SettingsCard } from "../components/feedback.tsx"
import { callApi } from "@audit/web-core/api"

export const Route = createFileRoute("/_app/settings/privacy")({
  staticData: { crumb: () => ({ label: tMacro`Privacy` }) },
  component: PrivacyPage,
})

function PrivacyPage() {
  const { t } = useLingui()

  const download = useMutation({
    mutationFn: async () => {
      const data = await callApi((api) => api.people.exportMine())
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" })
      const url = URL.createObjectURL(blob)
      const date = new Date().toISOString().slice(0, 10)
      const link = document.createElement("a")
      link.href = url
      link.download = `audit-personal-data-${date}.json`
      document.body.append(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
    },
  })

  return (
    <>
      <PageHeader title={t`Privacy`} description={t`Your personal data in this workspace.`} />
      <div className="space-y-6">
        <SettingsCard
          title={t`Download your data`}
          description={t`A JSON file with what the workspace keeps about you.`}
          footerNote={download.isSuccess ? t`Your file was downloaded.` : undefined}
          footer={
            <Button onClick={() => download.mutate()} disabled={download.isPending}>
              <Download aria-hidden="true" />
              {download.isPending ? <Trans>Preparing file…</Trans> : <Trans>Download JSON</Trans>}
            </Button>
          }
        >
          <p className="text-fg-muted">
            <Trans>
              It holds your profile, notification settings, the tasks, comments, messages and events
              you authored or were assigned, and the activity log entries about you. Content is
              limited to what you can currently see.
            </Trans>
          </p>
          {download.error !== null && <ErrorMessage error={download.error} />}
        </SettingsCard>
        <SettingsCard
          title={t`Who can read what`}
          description={t`What owners and admins can see of your conversations.`}
        >
          <p className="text-fg-muted">
            <Trans>
              Owners and admins can read private channels and personal notes for moderation, and
              every read is recorded in the audit log. They cannot read direct messages or group
              direct messages. Other members see only what they are part of.
            </Trans>
          </p>
        </SettingsCard>
      </div>
    </>
  )
}
