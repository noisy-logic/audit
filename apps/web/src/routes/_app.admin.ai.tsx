import { t as tMacro } from "@lingui/core/macro"
import { Trans, useLingui } from "@lingui/react/macro"
import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { createFileRoute } from "@tanstack/react-router"
import { useId, useState, type FormEvent, type ReactNode } from "react"
import { PlugZap } from "lucide-react"
import { toast } from "sonner"
import type {
  AiFeature,
  AiProvider,
  AiProviderInput,
  AiProviderKind,
  AiProviderPatch,
  AiSettings,
  AiSettingsInput,
} from "@audit/domain/ai/schema"
import type { AiProviderId } from "@audit/domain/ids"
import type { WorkspaceRole } from "@audit/domain/roles"
import { StatusBadge } from "../components/settings/parts.tsx"
import { Button } from "@audit/ui/button.tsx"
import { Checkbox } from "@audit/ui/checkbox.tsx"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@audit/ui/empty.tsx"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@audit/ui/dialog.tsx"
import { Input } from "@audit/ui/input.tsx"
import { Label } from "@audit/ui/label.tsx"
import { Select } from "@audit/ui/select.tsx"
import { Switch } from "@audit/ui/switch.tsx"
import {
  Table,
  TableBody,
  TableCard,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@audit/ui/table.tsx"
import { fieldWidth } from "../components/form.tsx"
import { ErrorMessage, LoadingRows, PageHeader, SettingsCard } from "../components/feedback.tsx"
import { aiKeys as assistantKeys } from "@audit/web-core/ai"
import { callApi } from "@audit/web-core/api"
import { FIELD_LIMITS, MONTH_PATTERN } from "@audit/web-core/forms"

/** Query keys for this page. Kept local: nothing outside the AI admin page reads them. */
const aiKeys = {
  settings: ["admin", "ai", "settings"] as const,
  providers: ["admin", "ai", "providers"] as const,
  usage: (month: string) => ["admin", "ai", "usage", month] as const,
}

const settingsQuery = queryOptions({
  queryKey: aiKeys.settings,
  queryFn: () => callApi((api) => api.aiAdmin.settings()),
})

const providersQuery = queryOptions({
  queryKey: aiKeys.providers,
  queryFn: () => callApi((api) => api.aiAdmin.providers()),
})

const FEATURES: readonly AiFeature[] = [
  "assistant",
  "semantic_search",
  "summaries",
  "doc_upkeep",
  "editor",
  "chat",
  "board",
  "calendar",
]

const ROLES: readonly WorkspaceRole[] = ["owner", "admin", "member", "guest"]

const PROVIDER_KINDS: readonly AiProviderKind[] = [
  "openai",
  "anthropic",
  "google",
  "openrouter",
  "openai_compatible",
]

/** Option value meaning "no provider". */
const NO_PROVIDER = "none"

/** Translated labels for the enumerations this page shows. */
function useAiLabels() {
  const { t } = useLingui()
  return {
    feature: {
      assistant: t`Assistant`,
      semantic_search: t`Semantic search`,
      summaries: t`Summaries`,
      doc_upkeep: t`Document upkeep`,
      editor: t`Editor`,
      chat: t`Chat`,
      board: t`Board`,
      calendar: t`Calendar`,
    } satisfies Record<AiFeature, string>,
    role: {
      owner: t`Owner`,
      admin: t`Admin`,
      member: t`Member`,
      guest: t`Guest`,
    } satisfies Record<WorkspaceRole, string>,
    kind: {
      openai: "OpenAI",
      anthropic: "Anthropic",
      google: "Google",
      openrouter: "OpenRouter",
      openai_compatible: t`OpenAI-compatible`,
    } satisfies Record<AiProviderKind, string>,
    status: {
      untested: t`Untested`,
      ok: t`Connected`,
      failed: t`Failed`,
    } satisfies Record<AiProvider["status"], string>,
  }
}

/** Trimmed text, or `undefined` when blank. Used so optional fields are omitted, not sent empty. */
const trimmedOrUndefined = (value: string): string | undefined => {
  const trimmed = value.trim()
  return trimmed === "" ? undefined : trimmed
}

/** `{ key: value }` when present, `{}` otherwise (the API types forbid explicit `undefined`). */
const present = <K extends string, V>(key: K, value: V | undefined): Partial<Record<K, V>> =>
  value === undefined ? {} : ({ [key]: value } as Record<K, V>)

export const Route = createFileRoute("/_app/admin/ai")({
  staticData: { crumb: () => ({ label: tMacro`AI` }) },
  component: AiAdminPage,
})

function AiAdminPage() {
  const { t } = useLingui()
  const settings = useQuery(settingsQuery)
  const providers = useQuery(providersQuery)

  return (
    <>
      <PageHeader
        title={t`AI`}
        description={t`Turn AI on for the workspace, choose the providers it uses and watch token use.`}
      />
      {(settings.isPending || providers.isPending) && <LoadingRows />}
      {settings.isError && (
        <ErrorMessage error={settings.error} onRetry={() => void settings.refetch()} />
      )}
      {providers.isError && (
        <ErrorMessage error={providers.error} onRetry={() => void providers.refetch()} />
      )}
      {settings.data !== undefined && providers.data !== undefined && (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
          <SettingsForm settings={settings.data} providers={providers.data} />
          <ProvidersCard providers={providers.data} />
          <ProviderCreateCard />
          <UsageCard />
        </div>
      )}
    </>
  )
}

/** A titled group of settings inside the workspace AI form. */
function SettingsSection({
  title,
  description,
  children,
}: {
  readonly title: string
  readonly description?: string
  readonly children: ReactNode
}) {
  const id = useId()
  return (
    <section
      aria-labelledby={id}
      className="space-y-3 border-t border-hairline pt-5 first:border-0 first:pt-0"
    >
      <div className="space-y-0.5">
        <h3 id={id} className="text-base font-medium text-fg-strong">
          {title}
        </h3>
        {description === undefined ? null : <p className="text-sm text-fg-muted">{description}</p>}
      </div>
      <div className="min-w-0 space-y-3">{children}</div>
    </section>
  )
}

/** A labelled switch row, with an optional explanation under the label. */
function SwitchRow({
  id,
  label,
  hint,
  checked,
  onChange,
}: {
  readonly id: string
  readonly label: string
  readonly hint?: string
  readonly checked: boolean
  readonly onChange: (checked: boolean) => void
}) {
  return (
    <div className="flex items-center justify-between gap-4 rounded-md border border-hairline px-3 py-(--row-py) max-md:min-h-11">
      <div className="min-w-0 space-y-0.5">
        <Label htmlFor={id} className="font-normal">
          {label}
        </Label>
        {hint === undefined ? null : (
          <p id={`${id}-hint`} className="text-xs text-fg-muted">
            {hint}
          </p>
        )}
      </div>
      <Switch
        id={id}
        aria-describedby={hint === undefined ? undefined : `${id}-hint`}
        checked={checked}
        onCheckedChange={onChange}
      />
    </div>
  )
}

function SettingsForm({
  settings,
  providers,
}: {
  readonly settings: AiSettings
  readonly providers: readonly AiProvider[]
}) {
  const { t } = useLingui()
  const labels = useAiLabels()
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState<AiSettings>(settings)
  const [budget, setBudget] = useState(
    settings.monthlyTokenBudget === null ? "" : String(settings.monthlyTokenBudget),
  )
  const [retention, setRetention] = useState(String(settings.conversationRetentionDays))

  const save = useMutation({
    mutationFn: (input: AiSettingsInput) =>
      callApi((api) => api.aiAdmin.updateSettings({ payload: input })),
    onSuccess: (saved) => {
      queryClient.setQueryData(aiKeys.settings, saved)
      // The assistant panel reads the workspace switches through the person's own status.
      void queryClient.invalidateQueries({ queryKey: assistantKeys.status })
      toast.success(t`AI settings saved`)
    },
  })

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const trimmedBudget = budget.trim()
    save.mutate({
      enabled: draft.enabled,
      defaultProviderId: draft.defaultProviderId,
      embeddingProviderId: draft.embeddingProviderId,
      allowedRoles: [...draft.allowedRoles],
      monthlyTokenBudget: trimmedBudget === "" ? null : Number(trimmedBudget),
      conversationRetentionDays: Number(retention.trim()),
      features: draft.features,
      generativeUi: draft.generativeUi,
    })
  }

  return (
    <SettingsCard
      title={t`Workspace AI`}
      description={t`AI is off until it is turned on here. Nothing is sent to a provider before then.`}
      onSubmit={onSubmit}
      footerNote={save.error === null ? undefined : <ErrorMessage error={save.error} />}
      footer={
        <Button type="submit" disabled={save.isPending}>
          <Trans>Save</Trans>
        </Button>
      }
    >
      <SettingsSection title={t`Access`} description={t`Who may use AI in this workspace.`}>
        <SwitchRow
          id="aiEnabled"
          label={t`AI enabled`}
          checked={draft.enabled}
          onChange={(checked) => setDraft({ ...draft, enabled: checked })}
        />
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">
            <Trans>Allowed roles</Trans>
          </legend>
          <div className="flex flex-wrap gap-x-6 gap-y-2 max-md:grid max-md:grid-cols-2 max-md:gap-x-4 max-md:gap-y-0">
            {ROLES.map((role) => (
              <div key={role} className="flex items-center gap-2 max-md:min-h-11">
                <Checkbox
                  id={`role-${role}`}
                  checked={draft.allowedRoles.includes(role)}
                  onCheckedChange={(checked) =>
                    setDraft((current) => ({
                      ...current,
                      allowedRoles: ROLES.filter((r) =>
                        r === role ? checked === true : current.allowedRoles.includes(r),
                      ),
                    }))
                  }
                />
                <Label
                  htmlFor={`role-${role}`}
                  className="font-normal max-md:flex-1 max-md:self-stretch"
                >
                  {labels.role[role]}
                </Label>
              </div>
            ))}
          </div>
        </fieldset>
      </SettingsSection>

      <SettingsSection
        title={t`Providers`}
        description={t`The provider that answers, and the one that indexes for semantic search.`}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="defaultProvider">
              <Trans>Default provider</Trans>
            </Label>
            <ProviderSelect
              id="defaultProvider"
              value={draft.defaultProviderId}
              providers={providers}
              onChange={(next) => setDraft({ ...draft, defaultProviderId: next })}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="embeddingProvider">
              <Trans>Embedding provider</Trans>
            </Label>
            <ProviderSelect
              id="embeddingProvider"
              value={draft.embeddingProviderId}
              providers={providers}
              onChange={(next) => setDraft({ ...draft, embeddingProviderId: next })}
            />
          </div>
        </div>
      </SettingsSection>

      <SettingsSection title={t`Limits`}>
        <div className="space-y-2">
          <Label htmlFor="monthlyTokenBudget">
            <Trans>Monthly token budget</Trans>
          </Label>
          <Input
            id="monthlyTokenBudget"
            type="number"
            inputMode="numeric"
            min={0}
            step={1}
            className={fieldWidth.xs}
            placeholder={t`No limit`}
            aria-describedby="monthlyTokenBudget-hint"
            value={budget}
            onChange={(event) => setBudget(event.currentTarget.value)}
          />
          <p id="monthlyTokenBudget-hint" className="text-xs text-fg-muted">
            <Trans>
              Leave empty for no limit. Counts input and output tokens across the workspace.
            </Trans>
          </p>
        </div>

        <div className="space-y-2">
          <Label htmlFor="conversationRetentionDays">
            <Trans>Keep AI conversations for (days)</Trans>
          </Label>
          <Input
            id="conversationRetentionDays"
            type="number"
            inputMode="numeric"
            min={1}
            max={3650}
            step={1}
            className={fieldWidth.xs}
            required
            aria-describedby="conversationRetentionDays-hint"
            value={retention}
            onChange={(event) => setRetention(event.currentTarget.value)}
          />
          <p id="conversationRetentionDays-hint" className="text-xs text-fg-muted">
            <Trans>
              Conversations unused for longer than this are deleted, with their messages.
            </Trans>
          </p>
        </div>
      </SettingsSection>

      <SettingsSection title={t`Features`} description={t`Each one can be turned off on its own.`}>
        <fieldset className="grid gap-2">
          <legend className="sr-only">
            <Trans>Features</Trans>
          </legend>
          {FEATURES.map((feature) => (
            <SwitchRow
              key={feature}
              id={`feature-${feature}`}
              label={labels.feature[feature]}
              checked={draft.features[feature]}
              onChange={(checked) =>
                setDraft((current) => ({
                  ...current,
                  features: { ...current.features, [feature]: checked },
                }))
              }
            />
          ))}
        </fieldset>
      </SettingsSection>

      <SettingsSection
        title={t`Answers`}
        description={t`How the assistant and summaries present what they find.`}
      >
        <SwitchRow
          id="aiGenerativeUi"
          label={t`Generated answers`}
          hint={t`Answers may include tables, charts, key figures and buttons that ask a follow-up question. Each person can still turn them off for themselves. Off: every answer is text, for everyone, and the instructions for them are not sent to the provider.`}
          checked={draft.generativeUi}
          onChange={(checked) => setDraft({ ...draft, generativeUi: checked })}
        />
      </SettingsSection>
    </SettingsCard>
  )
}

function ProviderSelect({
  id,
  value,
  providers,
  onChange,
}: {
  readonly id: string
  readonly value: AiProviderId | null
  readonly providers: readonly AiProvider[]
  readonly onChange: (next: AiProviderId | null) => void
}) {
  return (
    <Select
      value={value ?? NO_PROVIDER}
      onValueChange={(next) => onChange(next === NO_PROVIDER ? null : (next as AiProviderId))}
      id={id}
      className={fieldWidth.sm}
      options={[
        { value: NO_PROVIDER, label: <Trans>None</Trans> },
        ...providers.map((provider) => ({ value: provider.id, label: provider.name })),
      ]}
    />
  )
}

function ProvidersCard({ providers }: { readonly providers: readonly AiProvider[] }) {
  const { t, i18n } = useLingui()
  const labels = useAiLabels()
  const queryClient = useQueryClient()
  const [editing, setEditing] = useState<AiProvider | null>(null)
  const [pendingDelete, setPendingDelete] = useState<AiProvider | null>(null)

  const test = useMutation({
    mutationFn: (providerId: AiProviderId) =>
      callApi((api) => api.aiAdmin.testProvider({ params: { providerId } })),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: aiKeys.providers })
      if (result.ok) toast.success(t`Connection works (${result.latencyMs} ms)`)
      else toast.error(result.message)
    },
  })

  const remove = useMutation({
    mutationFn: (providerId: AiProviderId) =>
      callApi((api) => api.aiAdmin.deleteProvider({ params: { providerId } })),
    onSuccess: (_result, providerId) => {
      setPendingDelete(null)
      setEditing((current) => (current?.id === providerId ? null : current))
      void queryClient.invalidateQueries({ queryKey: aiKeys.providers })
      void queryClient.invalidateQueries({ queryKey: aiKeys.settings })
      toast.success(t`Provider deleted`)
    },
  })

  return (
    <>
      <section aria-labelledby="ai-providers" className="space-y-3">
        <div className="space-y-1">
          <h2 id="ai-providers" className="text-lg font-semibold text-fg-strong">
            <Trans>Providers</Trans>
          </h2>
          <p className="text-base text-fg-muted">
            <Trans>API keys are write-only. Only the last four characters are shown.</Trans>
          </p>
        </div>
        {providers.length === 0 ? (
          <Empty className="border border-hairline p-6 md:p-6">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <PlugZap aria-hidden="true" />
              </EmptyMedia>
              <EmptyTitle>
                <Trans>No providers yet</Trans>
              </EmptyTitle>
              <EmptyDescription>
                <Trans>Add one below, then choose it as the default provider.</Trans>
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <TableCard>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>
                    <Trans>Name</Trans>
                  </TableHead>
                  <TableHead>
                    <Trans>Kind</Trans>
                  </TableHead>
                  <TableHead>
                    <Trans>Chat model</Trans>
                  </TableHead>
                  <TableHead>
                    <Trans>Embedding model</Trans>
                  </TableHead>
                  <TableHead>
                    <Trans>Key</Trans>
                  </TableHead>
                  <TableHead>
                    <Trans>Status</Trans>
                  </TableHead>
                  <TableHead>
                    <span className="sr-only">
                      <Trans>Actions</Trans>
                    </span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {providers.map((provider) => (
                  <TableRow key={provider.id}>
                    <TableCell className="text-sm font-medium">{provider.name}</TableCell>
                    <TableCell className="text-sm">{labels.kind[provider.kind]}</TableCell>
                    <TableCell className="text-sm">{provider.chatModel}</TableCell>
                    <TableCell className="text-sm">
                      {provider.embeddingModel === "" ? (
                        <span className="text-fg-muted">
                          <Trans>None</Trans>
                        </span>
                      ) : (
                        <>
                          {provider.embeddingModel}
                          <span className="block text-xs text-fg-muted">
                            {provider.embeddingDimensions}
                          </span>
                        </>
                      )}
                    </TableCell>
                    <TableCell className="font-mono text-sm">
                      {provider.hasKey ? (
                        <>••••{provider.keyLast4}</>
                      ) : (
                        <span className="text-fg-muted">
                          <Trans>No key</Trans>
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-sm">
                      <StatusBadge
                        tone={
                          provider.status === "ok"
                            ? "success"
                            : provider.status === "failed"
                              ? "danger"
                              : "neutral"
                        }
                      >
                        {labels.status[provider.status]}
                      </StatusBadge>
                      {provider.lastTestedAt !== null && (
                        <span className="block text-xs text-fg-muted">
                          {new Intl.DateTimeFormat(i18n.locale, {
                            dateStyle: "medium",
                            timeStyle: "short",
                          }).format(provider.lastTestedAt)}
                        </span>
                      )}
                      {provider.lastTestError !== null && (
                        <span className="block text-xs text-danger">{provider.lastTestError}</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <div className="flex justify-end gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={test.isPending && test.variables === provider.id}
                          onClick={() => test.mutate(provider.id)}
                        >
                          <Trans>Test</Trans>
                        </Button>
                        <Button variant="outline" size="sm" onClick={() => setEditing(provider)}>
                          <Trans>Edit</Trans>
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setPendingDelete(provider)}
                        >
                          <Trans>Delete</Trans>
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableCard>
        )}
        {test.error !== null && <ErrorMessage error={test.error} />}
        {editing !== null && (
          <div className="space-y-4 rounded-md border border-hairline p-4">
            <h2 className="text-sm font-medium">
              <Trans>Edit provider</Trans>
            </h2>
            <ProviderForm
              key={editing.id}
              provider={editing}
              onDone={() => setEditing(null)}
              onCancel={() => setEditing(null)}
            />
          </div>
        )}
      </section>

      <Dialog
        open={pendingDelete !== null}
        onOpenChange={(open) => !open && setPendingDelete(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              <Trans>Delete provider?</Trans>
            </DialogTitle>
            <DialogDescription>
              <Trans>
                The provider and its stored key are removed. Features that use it stop working until
                another provider is chosen.
              </Trans>
            </DialogDescription>
          </DialogHeader>
          {remove.error !== null && <ErrorMessage error={remove.error} />}
          <DialogFooter>
            <Button variant="outline" onClick={() => setPendingDelete(null)}>
              <Trans>Cancel</Trans>
            </Button>
            <Button
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => {
                if (pendingDelete !== null) remove.mutate(pendingDelete.id)
              }}
            >
              <Trans>Delete</Trans>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

function ProviderCreateCard() {
  const { t } = useLingui()
  return (
    <SettingsCard
      title={t`Add provider`}
      description={t`The key is stored sealed and is never shown again.`}
    >
      <ProviderForm />
    </SettingsCard>
  )
}

/** Creates a provider when `provider` is absent, otherwise edits that provider. The kind is fixed. */
function ProviderForm({
  provider,
  onDone,
  onCancel,
}: {
  readonly provider?: AiProvider
  readonly onDone?: () => void
  readonly onCancel?: () => void
}) {
  const { t } = useLingui()
  const labels = useAiLabels()
  const queryClient = useQueryClient()
  const isEdit = provider !== undefined
  const [kind, setKind] = useState<AiProviderKind>(provider?.kind ?? "openai")
  const [name, setName] = useState(provider?.name ?? "")
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? "")
  const [apiKey, setApiKey] = useState("")
  const [chatModel, setChatModel] = useState(provider?.chatModel ?? "")
  const [embeddingModel, setEmbeddingModel] = useState(provider?.embeddingModel ?? "")
  const [dimensions, setDimensions] = useState(
    provider === undefined ? "" : String(provider.embeddingDimensions),
  )
  const baseUrlChanged = provider !== undefined && baseUrl.trim() !== provider.baseUrl
  const keyMissing = baseUrlChanged && trimmedOrUndefined(apiKey) === undefined

  const save = useMutation({
    mutationFn: (run: () => Promise<unknown>) => run(),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: aiKeys.providers })
      toast.success(isEdit ? t`Provider saved` : t`Provider added`)
      if (!isEdit) reset()
      onDone?.()
    },
  })

  const reset = () => {
    setName("")
    setBaseUrl("")
    setApiKey("")
    setChatModel("")
    setEmbeddingModel("")
    setDimensions("")
  }

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const dims = dimensions.trim()
    const key = trimmedOrUndefined(apiKey)
    if (keyMissing) return

    if (provider === undefined) {
      const input: AiProviderInput = {
        kind,
        name: name.trim(),
        chatModel: chatModel.trim(),
        ...present("baseUrl", trimmedOrUndefined(baseUrl)),
        ...present("apiKey", key),
        ...present("embeddingModel", trimmedOrUndefined(embeddingModel)),
        ...present("embeddingDimensions", dims === "" ? undefined : Number(dims)),
      }
      save.mutate(() => callApi((api) => api.aiAdmin.createProvider({ payload: input })))
      return
    }

    const patch: AiProviderPatch = {
      name: name.trim(),
      baseUrl: baseUrl.trim(),
      chatModel: chatModel.trim(),
      embeddingModel: embeddingModel.trim(),
      ...present("apiKey", key),
      ...present("embeddingDimensions", dims === "" ? undefined : Number(dims)),
    }
    save.mutate(() =>
      callApi((api) =>
        api.aiAdmin.updateProvider({ params: { providerId: provider.id }, payload: patch }),
      ),
    )
  }

  return (
    <form className="grid gap-4 md:grid-cols-2" onSubmit={onSubmit}>
      <div className="space-y-2">
        <Label htmlFor="aiProviderKind">
          <Trans>Kind</Trans>
        </Label>
        {isEdit ? (
          <p className="text-sm">{labels.kind[kind]}</p>
        ) : (
          <Select
            value={kind}
            onValueChange={(next) => setKind(next as AiProviderKind)}
            id="aiProviderKind"
            className={fieldWidth.sm}
            options={PROVIDER_KINDS.map((option) => ({
              value: option,
              label: labels.kind[option],
            }))}
          />
        )}
      </div>
      <div className="space-y-2">
        <Label htmlFor="aiProviderName">
          <Trans>Name</Trans>
        </Label>
        <Input
          id="aiProviderName"
          className={fieldWidth.md}
          required
          maxLength={FIELD_LIMITS.aiProviderName}
          value={name}
          onChange={(event) => setName(event.currentTarget.value)}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="aiProviderBaseUrl">
          <Trans>Base URL (optional)</Trans>
        </Label>
        <Input
          id="aiProviderBaseUrl"
          className={fieldWidth.lg}
          type="url"
          maxLength={FIELD_LIMITS.aiProviderUrl}
          placeholder={t`Provider default`}
          value={baseUrl}
          onChange={(event) => setBaseUrl(event.currentTarget.value)}
        />
        {baseUrlChanged && (
          <p className="text-xs text-fg-muted">
            <Trans>Changing the base URL requires re-entering the API key.</Trans>
          </p>
        )}
      </div>
      <div className="space-y-2">
        <Label htmlFor="aiProviderApiKey">
          <Trans>API key</Trans>
        </Label>
        <Input
          id="aiProviderApiKey"
          className={fieldWidth.md}
          type="password"
          autoComplete="off"
          maxLength={FIELD_LIMITS.aiProviderKey}
          required={!isEdit || baseUrlChanged}
          placeholder={
            baseUrlChanged
              ? t`Re-enter the API key for the new base URL`
              : isEdit && provider.hasKey
                ? t`Leave empty to keep ••••${provider.keyLast4 ?? ""}`
                : ""
          }
          value={apiKey}
          onChange={(event) => setApiKey(event.currentTarget.value)}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="aiProviderChatModel">
          <Trans>Chat model</Trans>
        </Label>
        <Input
          id="aiProviderChatModel"
          className={fieldWidth.md}
          required
          maxLength={FIELD_LIMITS.aiModel}
          value={chatModel}
          onChange={(event) => setChatModel(event.currentTarget.value)}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="aiProviderEmbeddingModel">
          <Trans>Embedding model (optional)</Trans>
        </Label>
        <Input
          id="aiProviderEmbeddingModel"
          className={fieldWidth.md}
          maxLength={FIELD_LIMITS.aiModel}
          value={embeddingModel}
          onChange={(event) => setEmbeddingModel(event.currentTarget.value)}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="aiProviderDimensions">
          <Trans>Embedding dimensions</Trans>
        </Label>
        <Input
          id="aiProviderDimensions"
          className={fieldWidth.xs}
          type="number"
          inputMode="numeric"
          min={0}
          max={4000}
          step={1}
          value={dimensions}
          onChange={(event) => setDimensions(event.currentTarget.value)}
        />
      </div>
      <div className="flex items-end gap-2 md:col-span-2">
        {save.error !== null && <ErrorMessage error={save.error} />}
        <div className="ml-auto flex gap-2">
          {onCancel !== undefined && (
            <Button type="button" variant="outline" onClick={onCancel}>
              <Trans>Cancel</Trans>
            </Button>
          )}
          <Button type="submit" disabled={save.isPending || keyMissing}>
            {isEdit ? <Trans>Save provider</Trans> : <Trans>Add provider</Trans>}
          </Button>
        </div>
      </div>
    </form>
  )
}

function UsageCard() {
  const { t, i18n } = useLingui()
  const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7))
  const usage = useQuery({
    queryKey: aiKeys.usage(month),
    queryFn: () => callApi((api) => api.aiAdmin.usage({ query: { month } })),
    enabled: MONTH_PATTERN.test(month),
  })
  const format = (value: number) => value.toLocaleString(i18n.locale)

  return (
    <SettingsCard title={t`Usage`} description={t`Tokens used in the chosen calendar month (UTC).`}>
      <div className="space-y-2">
        <Label htmlFor="usageMonth">
          <Trans>Month</Trans>
        </Label>
        <Input
          id="usageMonth"
          type="month"
          className={fieldWidth.xs}
          value={month}
          onChange={(event) => setMonth(event.currentTarget.value)}
        />
      </div>

      {usage.isPending && MONTH_PATTERN.test(month) && <LoadingRows rows={2} />}
      {usage.isError && <ErrorMessage error={usage.error} />}
      {usage.data !== undefined && (
        <>
          <dl className="grid gap-2 sm:grid-cols-3 [&>div]:rounded-lg [&>div]:border [&>div]:border-hairline [&>div]:px-3 [&>div]:py-2">
            <div>
              <dt className="text-xs text-fg-muted">
                <Trans>Calls</Trans>
              </dt>
              <dd className="text-lg font-semibold tabular-nums">
                {format(usage.data.totals.calls)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-fg-muted">
                <Trans>Input tokens</Trans>
              </dt>
              <dd className="text-lg font-semibold tabular-nums">
                {format(usage.data.totals.inputTokens)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-fg-muted">
                <Trans>Output tokens</Trans>
              </dt>
              <dd className="text-lg font-semibold tabular-nums">
                {format(usage.data.totals.outputTokens)}
              </dd>
            </div>
          </dl>
          <UsageTable title={t`By feature`} rows={usage.data.byFeature} format={format} />
          <UsageTable title={t`By person`} rows={usage.data.byPerson} format={format} />
          <UsageTable title={t`By provider`} rows={usage.data.byProvider} format={format} />
        </>
      )}
    </SettingsCard>
  )
}

function UsageTable({
  title,
  rows,
  format,
}: {
  readonly title: string
  readonly rows: readonly {
    readonly key: string
    readonly label: string
    readonly calls: number
    readonly inputTokens: number
    readonly outputTokens: number
  }[]
  readonly format: (value: number) => string
}) {
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-medium">{title}</h3>
      {rows.length === 0 ? (
        <p className="text-sm text-fg-muted">
          <Trans>No usage this month.</Trans>
        </p>
      ) : (
        <TableCard>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>
                  <Trans>Name</Trans>
                </TableHead>
                <TableHead className="text-end">
                  <Trans>Calls</Trans>
                </TableHead>
                <TableHead className="text-end">
                  <Trans>Input tokens</Trans>
                </TableHead>
                <TableHead className="text-end">
                  <Trans>Output tokens</Trans>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.key}>
                  <TableCell className="text-sm">{row.label}</TableCell>
                  <TableCell className="text-end text-sm">{format(row.calls)}</TableCell>
                  <TableCell className="text-end text-sm">{format(row.inputTokens)}</TableCell>
                  <TableCell className="text-end text-sm">{format(row.outputTokens)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableCard>
      )}
    </section>
  )
}
