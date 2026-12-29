/**
 * The workspace's assistant, for those who configure it: while no provider works, connecting one
 * comes first and is the only thing this page asks; then AI's switch and its providers (keys are
 * written, never read back: only their last four characters show), who may use it, each feature,
 * generated answers, the monthly budget and the month's use, and embedding everything again. Each
 * topic's title is above its rows.
 */
import type { SettingsPanelProps } from "@audit/component-sdk/web"
import { solid } from "@audit/component-sdk/web/solid"
import { Badge } from "@audit/kit/badge"
import { Banner } from "@audit/kit/banner"
import { Button } from "@audit/kit/button"
import { Checkbox, Switch as Toggle } from "@audit/kit/choice"
import { Field, Input, NumberField } from "@audit/kit/field"
import { Select } from "@audit/kit/select"
import { SettingsRow, SettingsSection } from "@audit/kit/settings"
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import {
  type ConnectionTest,
  keys,
  type ProviderView,
  type ReembedStatus,
  type Settings,
  type Usage,
} from "./api.ts"
import { providerNames } from "./provider-names.ts"
import { createQuery, useAssistant } from "./app.tsx"
import type { Word } from "./i18n.ts"

const KINDS: ReadonlyArray<{ readonly value: ProviderView["kind"]; readonly label: Word }> = [
  { value: "openai", label: "kindOpenai" },
  { value: "anthropic", label: "kindAnthropic" },
  { value: "google", label: "kindGoogle" },
  { value: "openrouter", label: "kindOpenrouter" },
  { value: "openai_compatible", label: "kindCompatible" },
]

const FEATURES: ReadonlyArray<{
  readonly key: keyof Settings["features"]
  readonly label: Word
  readonly help: Word
}> = [
  { key: "assistant", label: "featureAssistant", help: "featureAssistantHelp" },
  { key: "semantic_search", label: "featureSearch", help: "featureSearchHelp" },
  { key: "summaries", label: "featureSummaries", help: "featureSummariesHelp" },
  { key: "doc_upkeep", label: "featureUpkeep", help: "featureUpkeepHelp" },
  { key: "editor", label: "featureEditor", help: "featureEditorHelp" },
  { key: "chat", label: "featureChat", help: "featureChatHelp" },
  { key: "board", label: "featureBoard", help: "featureBoardHelp" },
]

const ROLES = ["owner", "admin", "member", "guest"] as const

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** The settings as the form edits them. */
interface Draft {
  enabled: boolean
  defaultProviderId: string | null
  embeddingProviderId: string | null
  allowedRoles: Array<(typeof ROLES)[number]>
  monthlyTokenBudget: number | null
  conversationRetentionDays: number
  features: { [K in keyof Settings["features"]]: boolean }
  generativeUi: boolean
}

const draftOf = (settings: Settings): Draft => ({
  ...settings,
  allowedRoles: [...settings.allowedRoles],
  features: { ...settings.features },
})

/** The form that adds a provider, or changes one (`provider`); a key left empty is kept. */
const ProviderForm = (props: {
  readonly provider?: ProviderView
  readonly onDone: () => void
  readonly onCancel?: () => void
}) => {
  const { context, t } = useAssistant()
  const [kind, setKind] = createSignal<ProviderView["kind"]>(props.provider?.kind ?? "openai")
  const [name, setName] = createSignal(props.provider?.name ?? "")
  const [baseUrl, setBaseUrl] = createSignal(props.provider?.baseUrl ?? "")
  const [apiKey, setApiKey] = createSignal("")
  const [chatModel, setChatModel] = createSignal(props.provider?.chatModel ?? "")
  const [embeddingModel, setEmbeddingModel] = createSignal(props.provider?.embeddingModel ?? "")
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string | null>(null)
  const submit = async (event: SubmitEvent) => {
    event.preventDefault()
    setBusy(true)
    setError(null)
    const body = {
      name: name().trim(),
      chatModel: chatModel().trim(),
      ...(baseUrl().trim() === "" ? {} : { baseUrl: baseUrl().trim() }),
      ...(apiKey() === "" ? {} : { apiKey: apiKey() }),
      ...(embeddingModel().trim() === "" ? {} : { embeddingModel: embeddingModel().trim() }),
    }
    try {
      if (props.provider === undefined)
        await context.api.json("POST", "/admin/providers", { kind: kind(), ...body })
      else await context.api.json("PATCH", `/admin/providers/${props.provider.id}`, body)
      context.toast({
        title: props.provider === undefined ? t("providerAdded") : t("providerSaved"),
        tone: "success",
      })
      setApiKey("")
      if (props.provider === undefined) {
        setName("")
        setChatModel("")
        setBaseUrl("")
        setEmbeddingModel("")
      }
      props.onDone()
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setBusy(false)
    }
  }
  return (
    <form class="ai-provider-form" onSubmit={(event) => void submit(event)}>
      <Show when={props.provider === undefined}>
        <Select
          label={t("kind")}
          options={KINDS.map((option) => ({ value: option.value, label: t(option.label) }))}
          value={kind()}
          onChange={(value) => setKind(value as ProviderView["kind"])}
        />
      </Show>
      <Field label={t("providerName")}>
        <Input
          value={name()}
          required
          maxLength={120}
          onInput={(event) => setName(event.currentTarget.value)}
        />
      </Field>
      <Field label={t("baseUrlOptional")} help={t("baseUrlHelp")}>
        <Input
          type="url"
          value={baseUrl()}
          maxLength={500}
          onInput={(event) => setBaseUrl(event.currentTarget.value)}
        />
      </Field>
      <Field
        label={t("apiKey")}
        help={
          props.provider?.keyLast4 !== null && props.provider?.keyLast4 !== undefined
            ? t("apiKeyKept", { last4: `••••${props.provider.keyLast4}` })
            : t("apiKeyHelp")
        }
      >
        <Input
          type="password"
          autocomplete="off"
          value={apiKey()}
          maxLength={500}
          onInput={(event) => setApiKey(event.currentTarget.value)}
        />
      </Field>
      <Field label={t("chatModel")}>
        <Input
          value={chatModel()}
          required
          maxLength={200}
          onInput={(event) => setChatModel(event.currentTarget.value)}
        />
      </Field>
      <Field label={t("embeddingModelOptional")} help={t("embeddingModelHelp")}>
        <Input
          value={embeddingModel()}
          maxLength={200}
          onInput={(event) => setEmbeddingModel(event.currentTarget.value)}
        />
      </Field>
      <Show when={error()}>
        {(message) => (
          <p class="ai-proposal-refusal" role="alert">
            {message()}
          </p>
        )}
      </Show>
      <div class="ai-form-actions">
        <Button type="submit" variant="primary" loading={busy()}>
          {props.provider === undefined ? t("addProvider") : t("saveProvider")}
        </Button>
        <Show when={props.onCancel}>
          {(cancel) => (
            <Button type="button" variant="ghost" onClick={cancel()}>
              {t("cancel")}
            </Button>
          )}
        </Show>
      </div>
    </form>
  )
}

const ProviderRow = (props: {
  readonly provider: ProviderView
  /** The provider's name, told apart from others of the same name. */
  readonly name: string
  readonly onChange: () => void
}) => {
  const { context, t } = useAssistant()
  const [editing, setEditing] = createSignal(false)
  const [testing, setTesting] = createSignal(false)
  const test = async () => {
    setTesting(true)
    try {
      const result = await context.api.json<ConnectionTest>(
        "POST",
        `/admin/providers/${props.provider.id}/test`,
      )
      context.toast(
        result.ok
          ? { title: t("testPassed", { ms: result.latencyMs }), tone: "success" }
          : { title: t("testFailed"), description: result.message, tone: "error" },
      )
    } catch (error) {
      context.toast({ title: t("testFailed"), description: errorText(error), tone: "error" })
    } finally {
      setTesting(false)
      props.onChange()
    }
  }
  const remove = async () => {
    const sure = await context.confirm({
      title: t("deleteProviderTitle", { name: props.name }),
      description: t("deleteProviderDescription"),
      confirmLabel: t("delete"),
      danger: true,
    })
    if (!sure) return
    try {
      await context.api.json("DELETE", `/admin/providers/${props.provider.id}`)
      context.toast({ title: t("providerDeleted"), tone: "success" })
    } catch (error) {
      context.toast({
        title: t("providerNotDeleted"),
        description: errorText(error),
        tone: "error",
      })
    }
    props.onChange()
  }
  const status = () => props.provider.status
  return (
    <SettingsRow
      stacked={editing()}
      label={
        <span class="ai-provider-name">
          {props.name}
          <Badge
            tone={status() === "ok" ? "success" : status() === "failed" ? "danger" : "neutral"}
          >
            {t(
              status() === "ok"
                ? "providerOk"
                : status() === "failed"
                  ? "providerFailed"
                  : "providerUntested",
            )}
          </Badge>
        </span>
      }
      description={
        <>
          {`${t(KINDS.find((kind) => kind.value === props.provider.kind)?.label ?? "kindCompatible")} · ${props.provider.chatModel}`}
          {props.provider.keyLast4 === null
            ? ` · ${t("noKey")}`
            : ` · ${t("key")} ••••${props.provider.keyLast4}`}
          <Show when={status() === "failed" && props.provider.lastTestError}>
            {(message) => <span class="ai-provider-error">{message()}</span>}
          </Show>
        </>
      }
    >
      <Show
        when={editing()}
        fallback={
          <div class="ai-row-actions">
            <Button
              size="sm"
              variant="secondary"
              loading={testing()}
              aria-label={t("testProvider", { name: props.name })}
              onClick={() => void test()}
            >
              {t("test")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-label={t("editProvider", { name: props.name })}
              onClick={() => setEditing(true)}
            >
              {t("edit")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-label={t("deleteProvider", { name: props.name })}
              onClick={() => void remove()}
            >
              {t("delete")}
            </Button>
          </div>
        }
      >
        <ProviderForm
          provider={props.provider}
          onDone={() => {
            setEditing(false)
            props.onChange()
          }}
          onCancel={() => setEditing(false)}
        />
      </Show>
    </SettingsRow>
  )
}

const UsageTable = (props: {
  readonly title: string
  readonly rows: ReadonlyArray<{
    readonly label: string
    readonly calls: number
    readonly tokens: number
  }>
}) => {
  const { t, number } = useAssistant()
  return (
    <div class="ai-table-wrap">
      <table class="ai-table">
        <caption>{props.title}</caption>
        <thead>
          <tr>
            <th scope="col">{props.title}</th>
            <th scope="col">{t("calls")}</th>
            <th scope="col">{t("tokens")}</th>
          </tr>
        </thead>
        <tbody>
          <For
            each={props.rows}
            fallback={
              <tr>
                <td colSpan={3}>{t("noUse")}</td>
              </tr>
            }
          >
            {(row) => (
              <tr>
                <th scope="row">{row.label}</th>
                <td class="ai-num">{number(row.calls)}</td>
                <td class="ai-num">{number(row.tokens)}</td>
              </tr>
            )}
          </For>
        </tbody>
      </table>
    </div>
  )
}

const Admin = (_props: SettingsPanelProps) => {
  const { context, t, number } = useAssistant()
  const settings = createQuery(context, () => ({
    queryKey: keys.settings,
    queryFn: () => context.api.json<Settings>("GET", "/admin/settings"),
  }))
  const providers = createQuery(context, () => ({
    queryKey: keys.providers,
    queryFn: () => context.api.json<ReadonlyArray<ProviderView>>("GET", "/admin/providers"),
  }))
  const [month, setMonth] = createSignal(new Date().toISOString().slice(0, 7))
  const usage = createQuery(context, () => ({
    queryKey: keys.usage(month()),
    queryFn: () => context.api.json<Usage>("GET", `/admin/usage?month=${month()}`),
  }))
  const reembed = createQuery(context, () => ({
    queryKey: keys.reembed,
    queryFn: () => context.api.json<ReembedStatus>("GET", "/admin/reembed"),
  }))
  // While a reembed runs, its progress is read every few seconds.
  createEffect(() => {
    if (reembed().data?.state !== "queued") return
    const timer = setInterval(() => void reembed().refetch(), 3000)
    onCleanup(() => clearInterval(timer))
  })
  const [form, setForm] = createStore<Draft>({
    enabled: false,
    defaultProviderId: null,
    embeddingProviderId: null,
    allowedRoles: [],
    monthlyTokenBudget: null,
    conversationRetentionDays: 90,
    features: {
      assistant: true,
      semantic_search: true,
      summaries: true,
      doc_upkeep: true,
      editor: true,
      chat: true,
      board: true,
    },
    generativeUi: true,
  })
  /** The settings as the server last stored them; every save starts from it. */
  const [stored, setStored] = createSignal<Draft | null>(null)
  const loaded = () => stored() !== null
  createEffect(() => {
    const data = settings().data
    if (data === undefined || loaded()) return
    setForm(reconcile(draftOf(data)))
    setStored(draftOf(data))
  })
  const [saving, setSaving] = createSignal(false)
  const refreshProviders = () => {
    void context.queryClient.invalidateQueries({ queryKey: keys.providers })
    void context.queryClient.invalidateQueries({ queryKey: keys.availability })
  }
  /** Saves run one after another, each on what the one before stored. */
  let queue = Promise.resolve()
  /** Stores `patch` over what is stored; refused, the fields it changed go back. */
  const store = (patch: Partial<Draft>) => {
    queue = queue.then(async () => {
      const base = stored()
      if (base === null) return
      try {
        const saved = await context.api.json<Settings>("PUT", "/admin/settings", {
          ...base,
          ...patch,
        })
        setStored(draftOf(saved))
        context.toast({ title: t("aiSettingsSaved"), tone: "success" })
        void context.queryClient.invalidateQueries({ queryKey: keys.availability })
      } catch (error) {
        setForm(
          Object.fromEntries(Object.keys(patch).map((key) => [key, base[key as keyof Draft]])),
        )
        context.toast({
          title: t("settingsNotSaved"),
          description: errorText(error),
          tone: "error",
        })
      }
    })
    return queue
  }
  // A switch, a picker or a box applies at once and says so; the numbers wait for their Save.
  const apply = (patch: Partial<Draft>) => {
    setForm(patch)
    // A picker redrawn with new options says its value again: what is stored is not saved again.
    const base = stored()
    const same = (key: string) =>
      base !== null &&
      JSON.stringify(base[key as keyof Draft]) === JSON.stringify(patch[key as keyof Draft])
    if (Object.keys(patch).every(same)) return
    void store(patch)
  }
  const save = async (event: SubmitEvent) => {
    event.preventDefault()
    setSaving(true)
    await store({
      monthlyTokenBudget: form.monthlyTokenBudget,
      conversationRetentionDays: form.conversationRetentionDays,
    })
    setSaving(false)
  }
  const list = () => providers().data ?? []
  const working = () => list().some((provider) => provider.status !== "failed")
  const names = createMemo(() => providerNames(list()))
  const providerOptions = (empty: Word) => [
    { value: "", label: t(empty) },
    ...list().map((provider) => ({
      value: provider.id,
      label: names().get(provider.id) ?? provider.name,
    })),
  ]
  const usageRows = (rows: Usage["byFeature"], label: (key: string | null) => string) =>
    rows.map((row) => ({ label: label(row.key), calls: row.calls, tokens: row.input + row.output }))
  return (
    <div class="ai-settings">
      <Show when={providers().data !== undefined && !working()}>
        <Banner tone="info" title={t("connectTitle")}>
          {t("connectDescription")}
        </Banner>
      </Show>
      <SettingsSection title={t("providers")} description={t("providersDescription")}>
        <For each={list()}>
          {(provider) => (
            <ProviderRow
              provider={provider}
              name={names().get(provider.id) ?? provider.name}
              onChange={refreshProviders}
            />
          )}
        </For>
        <SettingsRow label={t("addProvider")} description={t("addProviderHelp")} stacked>
          <ProviderForm onDone={refreshProviders} />
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title={t("aiSection")} description={t("aiSectionDescription")}>
        <SettingsRow label={t("aiEnabled")} description={t("aiEnabledHelp")}>
          <Toggle
            label={t("aiEnabled")}
            hideLabel
            checked={form.enabled}
            disabled={!loaded()}
            onChange={(checked) => apply({ enabled: checked })}
          />
        </SettingsRow>
        <SettingsRow label={t("defaultProvider")} description={t("defaultProviderHelp")}>
          <Select
            label={t("defaultProvider")}
            hideLabel
            options={providerOptions("noProvider")}
            value={form.defaultProviderId ?? ""}
            disabled={!loaded()}
            onChange={(value) => apply({ defaultProviderId: value === "" ? null : value })}
          />
        </SettingsRow>
        <SettingsRow label={t("embeddingProvider")} description={t("embeddingProviderHelp")}>
          <Select
            label={t("embeddingProvider")}
            hideLabel
            options={providerOptions("noEmbedding")}
            value={form.embeddingProviderId ?? ""}
            disabled={!loaded()}
            onChange={(value) => apply({ embeddingProviderId: value === "" ? null : value })}
          />
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title={t("whoMayUse")} description={t("whoMayUseDescription")}>
        <For each={ROLES}>
          {(role) => (
            <SettingsRow label={t(`role_${role}`)}>
              <Checkbox
                label={t(`role_${role}`)}
                hideLabel
                checked={form.allowedRoles.includes(role)}
                disabled={!loaded()}
                onChange={(checked) =>
                  apply({
                    allowedRoles: checked
                      ? [...form.allowedRoles, role]
                      : form.allowedRoles.filter((candidate) => candidate !== role),
                  })
                }
              />
            </SettingsRow>
          )}
        </For>
      </SettingsSection>
      <SettingsSection title={t("features")} description={t("featuresDescription")}>
        <For each={FEATURES}>
          {(feature) => (
            <SettingsRow label={t(feature.label)} description={t(feature.help)}>
              <Toggle
                label={t(feature.label)}
                hideLabel
                checked={form.features[feature.key]}
                disabled={!loaded()}
                onChange={(checked) =>
                  apply({ features: { ...form.features, [feature.key]: checked } })
                }
              />
            </SettingsRow>
          )}
        </For>
      </SettingsSection>
      <SettingsSection title={t("answers")} description={t("answersAdminDescription")}>
        <SettingsRow label={t("generatedAnswers")} description={t("generatedAnswersAdminHelp")}>
          <Toggle
            label={t("generatedAnswers")}
            hideLabel
            checked={form.generativeUi}
            disabled={!loaded()}
            onChange={(checked) => apply({ generativeUi: checked })}
          />
        </SettingsRow>
      </SettingsSection>
      <form onSubmit={(event) => void save(event)}>
        <SettingsSection title={t("budget")} description={t("budgetDescription")}>
          {/* A number names itself, with its help under it, as the workspace's own limits do. */}
          <div class="px-4 py-3">
            <NumberField
              label={t("monthlyBudget")}
              help={t("monthlyBudgetHelp")}
              class="sm:max-w-60"
              min={0}
              step={1000}
              value={form.monthlyTokenBudget ?? Number.NaN}
              onChange={(value) =>
                setForm(
                  "monthlyTokenBudget",
                  Number.isFinite(value) && value >= 0 ? Math.round(value) : null,
                )
              }
            />
          </div>
          <div class="px-4 py-3">
            <NumberField
              label={t("retention")}
              help={t("retentionHelp")}
              class="sm:max-w-60"
              min={1}
              max={3650}
              value={form.conversationRetentionDays}
              onChange={(value) =>
                setForm(
                  "conversationRetentionDays",
                  Math.min(3650, Math.max(1, Math.round(value) || 90)),
                )
              }
            />
          </div>
          <div class="px-4 pt-1 pb-3">
            <Button type="submit" variant="primary" loading={saving()} disabled={!loaded()}>
              {t("save")}
            </Button>
          </div>
        </SettingsSection>
      </form>
      <SettingsSection title={t("usage")} description={t("usageDescription")}>
        <div class="px-4 py-3">
          <Field label={t("month")} class="sm:max-w-60">
            <Input
              type="month"
              value={month()}
              onChange={(event) =>
                event.currentTarget.value !== "" && setMonth(event.currentTarget.value)
              }
            />
          </Field>
        </div>
        <SettingsRow label={t("usageTotal")} description={t("usageTotalHelp")} stacked>
          <p class="ai-usage-total">
            {(() => {
              const rows = usage().data?.byFeature ?? []
              const tokens = rows.reduce((sum, row) => sum + row.input + row.output, 0)
              const budget = settings().data?.monthlyTokenBudget ?? null
              return budget === null
                ? t("usedNoBudget", { tokens: number(tokens) })
                : t("usedOfBudget", { tokens: number(tokens), budget: number(budget) })
            })()}
          </p>
          <UsageTable
            title={t("byFeature")}
            rows={usageRows(usage().data?.byFeature ?? [], (key) => key ?? "—")}
          />
          <UsageTable
            title={t("byPerson")}
            rows={usageRows(usage().data?.byPerson ?? [], (key) => key ?? t("nobody"))}
          />
          <UsageTable
            title={t("byProvider")}
            rows={usageRows(
              usage().data?.byProvider ?? [],
              (key) => list().find((provider) => provider.id === key)?.name ?? t("removedProvider"),
            )}
          />
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title={t("reembed")} description={t("reembedDescription")}>
        <SettingsRow
          label={t("reembedRow")}
          description={(() => {
            const status = reembed().data
            if (status === undefined) return ""
            const waiting = t("passagesWaiting", { count: number(status.waiting) })
            return status.state === "queued"
              ? `${t("reembedRunning", { count: number(status.count ?? 0) })} ${waiting}`
              : status.state === "done"
                ? `${t("reembedDone")} ${waiting}`
                : waiting
          })()}
        >
          <Button
            variant="secondary"
            loading={reembed().data?.state === "queued"}
            onClick={async () => {
              const sure = await context.confirm({
                title: t("reembedTitle"),
                description: t("reembedConfirm"),
                confirmLabel: t("reembedRow"),
              })
              if (!sure) return
              try {
                await context.api.json("POST", "/admin/reembed")
              } catch (error) {
                context.toast({
                  title: t("reembedFailed"),
                  description: errorText(error),
                  tone: "error",
                })
              }
              void reembed().refetch()
            }}
          >
            {t("reembedRow")}
          </Button>
        </SettingsRow>
      </SettingsSection>
    </div>
  )
}

export default solid(Admin)
