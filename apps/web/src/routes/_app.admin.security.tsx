import { t as tMacro } from "@lingui/core/macro"
import { Trans, useLingui } from "@lingui/react/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { createFileRoute, Link } from "@tanstack/react-router"
import type { FormEvent } from "react"
import { Button } from "@audit/ui/button.tsx"
import { Label } from "@audit/ui/label.tsx"
import { Switch } from "@audit/ui/switch.tsx"
import { Textarea } from "@audit/ui/textarea.tsx"
import { ErrorMessage, LoadingRows, PageHeader, SettingsCard } from "../components/feedback.tsx"
import { SaveActions, SaveStatus, SummaryRow, useDraft } from "../components/settings/parts.tsx"
import { callApi } from "@audit/web-core/api"
import { keys, workspaceQuery } from "@audit/web-core/queries"
import { FIELD_LIMITS } from "@audit/web-core/forms"

/** Named as the translated messages name their placeholder. */
const MIN_PASSWORD_LENGTH = FIELD_LIMITS.passwordMin

export const Route = createFileRoute("/_app/admin/security")({
  staticData: { crumb: () => ({ label: tMacro`Security` }) },
  component: SecurityPage,
})

/** Password policy minimum; mirrors the `Password` schema in `@audit/domain/identity/schema`. */

type Mode = "closed" | "domains"

interface Policy {
  readonly mode: Mode
  readonly domains: readonly string[]
  readonly breachedCheck: boolean
}

function SecurityPage() {
  const { t } = useLingui()
  const workspace = useQuery(workspaceQuery)

  return (
    <>
      <PageHeader
        title={t`Security`}
        description={t`Sign-up rules and password checks for the whole workspace.`}
      />
      {workspace.isPending ? (
        <LoadingRows rows={6} />
      ) : workspace.isError ? (
        <ErrorMessage error={workspace.error} onRetry={() => void workspace.refetch()} />
      ) : (
        <SecurityCards
          policy={{
            mode: workspace.data.signupPolicy.mode === "domains" ? "domains" : "closed",
            domains: workspace.data.signupPolicy.domains,
            breachedCheck: workspace.data.settings.breachedPasswordCheck ?? false,
          }}
          sessionDays={workspace.data.settings.sessionDays}
          idleDays={workspace.data.settings.idleDays}
        />
      )}
    </>
  )
}

/** Both cards save through one endpoint; each sends the other's value as the server has it. */
function useSaveSecurity() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: Policy) =>
      callApi((api) =>
        api.admin.updateSecurity({
          payload: {
            signupPolicy: { mode: input.mode, domains: [...input.domains] },
            breachedPasswordCheck: input.breachedCheck,
          },
        }),
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: keys.workspace })
      await queryClient.invalidateQueries({ queryKey: keys.adminOverview })
    },
  })
}

function SecurityCards({
  policy,
  sessionDays,
  idleDays,
}: {
  readonly policy: Policy
  readonly sessionDays: number
  readonly idleDays: number
}) {
  const { t } = useLingui()
  return (
    <div className="space-y-6">
      <SignupCard policy={policy} />
      <PasswordsCard policy={policy} />
      <SettingsCard
        title={t`Sessions and sign-in`}
        description={t`Session length, idle timeout and two-factor policy are edited in workspace settings.`}
        footer={
          <Button variant="outline" render={<Link to="/admin/workspace" />}>
            <Trans>Open workspace settings</Trans>
          </Button>
        }
      >
        <dl className="divide-y divide-hairline">
          <SummaryRow label={t`Session length`}>{t`${sessionDays} days`}</SummaryRow>
          <SummaryRow label={t`Idle timeout`}>{t`${idleDays} days`}</SummaryRow>
          <SummaryRow label={t`Minimum password length`}>
            {t`${MIN_PASSWORD_LENGTH} characters`}
          </SummaryRow>
        </dl>
      </SettingsCard>
    </div>
  )
}

function SignupCard({ policy }: { readonly policy: Policy }) {
  const { t } = useLingui()
  const draft = useDraft({ mode: policy.mode, domains: policy.domains.join("\n") })
  const save = useSaveSecurity()
  const domains = parseDomains(draft.value.domains)
  const missingDomains = draft.value.mode === "domains" && domains.length === 0

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (missingDomains) return
    const sent = draft.value
    save.mutate(
      { mode: sent.mode, domains, breachedCheck: policy.breachedCheck },
      // The server keeps domains as a list; show them back the way it will send them.
      { onSuccess: () => draft.saved({ ...sent, domains: domains.join("\n") }) },
    )
  }

  return (
    <SettingsCard
      title={t`Sign-up`}
      description={t`Choose who can create an account on this workspace.`}
      onSubmit={onSubmit}
      footerNote={<SaveStatus dirty={draft.dirty} saved={save.isSuccess} failed={save.isError} />}
      footer={<SaveActions dirty={draft.dirty} pending={save.isPending} onDiscard={draft.reset} />}
    >
      <fieldset className="space-y-2">
        <legend className="mb-2 font-medium">
          <Trans>Sign-up policy</Trans>
        </legend>
        {(
          [
            ["closed", t`Closed: people join only by invitation`],
            ["domains", t`Open to listed email domains`],
          ] as const
        ).map(([mode, label]) => (
          <label
            key={mode}
            className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md border border-hairline px-3 has-checked:border-accent/60 has-checked:bg-accent/5 md:min-h-10"
          >
            <input
              type="radio"
              name="signupMode"
              value={mode}
              checked={draft.value.mode === mode}
              onChange={() => draft.set({ mode })}
              className="size-4 accent-accent"
            />
            {label}
          </label>
        ))}
      </fieldset>

      <div className="space-y-2">
        <Label htmlFor="signupDomains">
          <Trans>Allowed email domains</Trans>
        </Label>
        <Textarea
          id="signupDomains"
          rows={4}
          value={draft.value.domains}
          disabled={draft.value.mode !== "domains"}
          placeholder={t`example.com`}
          aria-invalid={missingDomains || undefined}
          aria-describedby={
            missingDomains ? "signupDomains-error signupDomains-hint" : "signupDomains-hint"
          }
          onChange={(event) => draft.set({ domains: event.currentTarget.value })}
        />
        {missingDomains && (
          <p id="signupDomains-error" className="text-sm text-danger">
            <Trans>Add at least one domain, or close sign-up.</Trans>
          </p>
        )}
        <p id="signupDomains-hint" className="text-sm text-fg-muted">
          <Trans>One domain per line or comma separated.</Trans>
        </p>
      </div>
      {save.error !== null && <ErrorMessage error={save.error} />}
    </SettingsCard>
  )
}

function PasswordsCard({ policy }: { readonly policy: Policy }) {
  const { t } = useLingui()
  const draft = useDraft({ breachedCheck: policy.breachedCheck })
  const save = useSaveSecurity()

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const sent = draft.value
    save.mutate(
      { mode: policy.mode, domains: policy.domains, breachedCheck: sent.breachedCheck },
      { onSuccess: () => draft.saved(sent) },
    )
  }

  return (
    <SettingsCard
      title={t`Passwords`}
      description={t`Rules every new password must meet.`}
      onSubmit={onSubmit}
      footerNote={<SaveStatus dirty={draft.dirty} saved={save.isSuccess} failed={save.isError} />}
      footer={<SaveActions dirty={draft.dirty} pending={save.isPending} onDiscard={draft.reset} />}
    >
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <Label htmlFor="breachedCheck">
            <Trans>Check passwords against breach lists</Trans>
          </Label>
          <p id="breachedCheckHelp" className="text-fg-muted">
            <Trans>
              Rejects passwords found in known breaches. Minimum length is {MIN_PASSWORD_LENGTH}{" "}
              characters.
            </Trans>
          </p>
        </div>
        <Switch
          id="breachedCheck"
          aria-describedby="breachedCheckHelp"
          checked={draft.value.breachedCheck}
          onCheckedChange={(checked) => draft.set({ breachedCheck: checked })}
        />
      </div>
      {save.error !== null && <ErrorMessage error={save.error} />}
    </SettingsCard>
  )
}

/** Splits free-text domains on newlines, commas and spaces, lower-cases and drops blanks. */
function parseDomains(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((domain) => domain.trim().toLowerCase())
    .filter((domain) => domain.length > 0)
}
