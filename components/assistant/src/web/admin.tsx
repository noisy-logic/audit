/**
 * The workspace's assistant, for those who configure it: while no provider works, connecting one
 * comes first and is the only thing this page asks, with a key and nothing else; then its
 * providers, each with its model to pick (keys are written, never read back: only their last four
 * characters show), AI's switch, who may use it, each feature,
 * generated answers, the monthly budget and the month's use, and embedding everything again. Each
 * topic's title is above its rows.
 */
import { ComponentApiError, type SettingsPanelProps } from "@audit/component-sdk/web"
import { solid } from "@audit/component-sdk/web/solid"
import { Badge } from "@audit/kit/badge"
import { Banner } from "@audit/kit/banner"
import { Button } from "@audit/kit/button"
import { Checkbox, Switch as Toggle } from "@audit/kit/choice"
import { Field, Input, NumberField } from "@audit/kit/field"
import { Combobox, type Option, Select } from "@audit/kit/select"
import { SettingsRow, SettingsSection } from "@audit/kit/settings"
import { Skeleton } from "@audit/kit/skeleton"
import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js"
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
import { createQuery, type Translate, useAssistant } from "./app.tsx"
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

/** Why saving a provider was refused, in the reader's words where the form can say what to do. */
const refusal = (error: unknown, t: Translate) => {
  const body = error instanceof ComponentApiError ? error.body : undefined
  const code = (body as { error?: { code?: string } } | undefined)?.error?.code
  if (code === "key_refused") return { needsModel: false, text: t("keyRefused") }
  if (code === "model_needed") return { needsModel: true, text: t("modelNeeded") }
  return { needsModel: false, text: errorText(error) }
}

/** A form's own field errors, in place of the browser's bubbles; the first invalid field takes focus. */
type FieldErrors = Readonly<
  Partial<Record<"name" | "baseUrl" | "apiKey" | "chatModel", string | undefined>>
>

const showErrors = (
  form: HTMLFormElement | undefined,
  errors: FieldErrors,
  set: (errors: FieldErrors) => void,
) => {
  const found = Object.fromEntries(Object.entries(errors).filter(([, text]) => text !== undefined))
  set(found)
  form?.querySelector<HTMLElement>("[aria-invalid='true']")?.focus()
  return Object.keys(found).length > 0
}

/** The base URL a provider needs: a whole http(s) address. */
const baseUrlError = (value: string, t: Translate) =>
  value === ""
    ? t("baseUrlMissing")
    : /^https?:\/\/[^\s/]+/.test(value)
      ? undefined
      : t("baseUrlInvalid")

/** The focus on a form's first field: the button that opened it is gone. */
const focusFirst = (form: HTMLElement | undefined) =>
  form?.querySelector<HTMLElement>("button, input")?.focus()

const Refusal = (props: { readonly text: string | null }) => (
  <Show when={props.text}>
    {(message) => (
      <p class="ai-proposal-refusal" role="alert">
        {message()}
      </p>
    )}
  </Show>
)

/**
 * Connects a provider with what only the person knows: where, and its key. The server reads its
 * models and tries one, so what is saved works; a model is asked for only where there is no list.
 */
const AddProvider = (props: {
  /** Opened by a press: the focus goes to its first field. */
  readonly takesFocus: boolean
  readonly onAdded: (provider: ProviderView) => void
  readonly onCancel?: () => void
}) => {
  const { context, t } = useAssistant()
  const [kind, setKind] = createSignal<ProviderView["kind"]>("openai")
  const [baseUrl, setBaseUrl] = createSignal("")
  const [apiKey, setApiKey] = createSignal("")
  const [needsModel, setNeedsModel] = createSignal(false)
  const [chatModel, setChatModel] = createSignal("")
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string | null>(null)
  const [fieldErrors, setFieldErrors] = createSignal<FieldErrors>({})
  const ownServer = () => kind() === "openai_compatible"
  let form: HTMLFormElement | undefined
  onMount(() => props.takesFocus && focusFirst(form))
  const submit = async (event: SubmitEvent) => {
    event.preventDefault()
    const errors: FieldErrors = {
      baseUrl: ownServer() ? baseUrlError(baseUrl().trim(), t) : undefined,
      apiKey: !ownServer() && apiKey().trim() === "" ? t("apiKeyMissing") : undefined,
      chatModel: needsModel() && chatModel().trim() === "" ? t("chatModelMissing") : undefined,
    }
    if (showErrors(form, errors, setFieldErrors)) return
    setBusy(true)
    setError(null)
    try {
      const provider = await context.api.json<ProviderView>("POST", "/admin/providers", {
        kind: kind(),
        ...(ownServer() ? { baseUrl: baseUrl().trim() } : {}),
        ...(apiKey().trim() === "" ? {} : { apiKey: apiKey().trim() }),
        ...(needsModel() && chatModel().trim() !== "" ? { chatModel: chatModel().trim() } : {}),
      })
      setApiKey("")
      setBaseUrl("")
      setChatModel("")
      setNeedsModel(false)
      props.onAdded(provider)
    } catch (failure) {
      const refused = refusal(failure, t)
      if (refused.needsModel) setNeedsModel(true)
      setError(refused.text)
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      ref={(element) => (form = element)}
      class="ai-provider-form"
      noValidate
      onSubmit={(event) => void submit(event)}
    >
      <Select
        label={t("kind")}
        options={KINDS.map((option) => ({ value: option.value, label: t(option.label) }))}
        value={kind()}
        onChange={(value) => {
          setKind(value as ProviderView["kind"])
          setNeedsModel(false)
          setError(null)
          setFieldErrors({})
        }}
      />
      <Show when={ownServer()}>
        <Field label={t("baseUrl")} help={t("ownServerHelp")} error={fieldErrors().baseUrl}>
          <Input
            type="url"
            value={baseUrl()}
            required
            maxLength={500}
            placeholder="https://models.example.com/v1"
            onInput={(event) => setBaseUrl(event.currentTarget.value)}
          />
        </Field>
      </Show>
      <Field
        label={t(ownServer() ? "apiKeyOptional" : "apiKey")}
        help={t("apiKeyHelp")}
        error={fieldErrors().apiKey}
      >
        <Input
          type="password"
          autocomplete="off"
          value={apiKey()}
          required={!ownServer()}
          maxLength={500}
          onInput={(event) => setApiKey(event.currentTarget.value)}
        />
      </Field>
      <Show when={needsModel()}>
        <Field label={t("chatModel")} error={fieldErrors().chatModel}>
          <Input
            value={chatModel()}
            required
            maxLength={200}
            onInput={(event) => setChatModel(event.currentTarget.value)}
          />
        </Field>
      </Show>
      <Refusal text={error()} />
      <div class="ai-form-actions">
        <Button type="submit" variant="primary" loading={busy()}>
          {t("connect")}
        </Button>
        <Show when={props.onCancel}>
          {(cancel) => (
            <Button type="button" variant="ghost" disabled={busy()} onClick={cancel()}>
              {t("cancel")}
            </Button>
          )}
        </Show>
        <output class="ai-form-status">{busy() ? t("connecting") : ""}</output>
      </div>
    </form>
  )
}

/** Changes a provider; a key left empty is kept. Its chat model is picked on its row. */
const EditProvider = (props: {
  readonly provider: ProviderView
  readonly onDone: () => void
  readonly onCancel: () => void
}) => {
  const { context, t } = useAssistant()
  const [name, setName] = createSignal(props.provider.name)
  const [baseUrl, setBaseUrl] = createSignal(props.provider.baseUrl)
  const [apiKey, setApiKey] = createSignal("")
  const [chatModel, setChatModel] = createSignal(props.provider.chatModel)
  const [embeddingModel, setEmbeddingModel] = createSignal(props.provider.embeddingModel)
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string | null>(null)
  const [fieldErrors, setFieldErrors] = createSignal<FieldErrors>({})
  const listed = () => props.provider.models.length > 0
  let form: HTMLFormElement | undefined
  onMount(() => focusFirst(form))
  const embedders = () => modelOptions(props.provider, "embedding", props.provider.embeddingModel)
  const submit = async (event: SubmitEvent) => {
    event.preventDefault()
    const errors: FieldErrors = {
      name: name().trim() === "" ? t("nameMissing") : undefined,
      // Only a server of one's own needs an address; the others may leave theirs empty.
      baseUrl:
        props.provider.kind === "openai_compatible" || baseUrl().trim() !== ""
          ? baseUrlError(baseUrl().trim(), t)
          : undefined,
      chatModel: !listed() && chatModel().trim() === "" ? t("chatModelMissing") : undefined,
    }
    if (showErrors(form, errors, setFieldErrors)) return
    setBusy(true)
    setError(null)
    try {
      await context.api.json("PATCH", `/admin/providers/${props.provider.id}`, {
        name: name().trim(),
        baseUrl: baseUrl().trim(),
        ...(apiKey().trim() === "" ? {} : { apiKey: apiKey().trim() }),
        ...(listed() ? {} : { chatModel: chatModel().trim() }),
        embeddingModel: embeddingModel().trim(),
      })
      context.toast({ title: t("providerSaved"), tone: "success" })
      props.onDone()
    } catch (failure) {
      setError(refusal(failure, t).text)
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      ref={(element) => (form = element)}
      class="ai-provider-form"
      noValidate
      onSubmit={(event) => void submit(event)}
    >
      <Field label={t("providerName")} error={fieldErrors().name}>
        <Input
          value={name()}
          required
          maxLength={120}
          onInput={(event) => setName(event.currentTarget.value)}
        />
      </Field>
      <Show when={props.provider.kind !== "google"}>
        <Field
          label={t(props.provider.kind === "openai_compatible" ? "baseUrl" : "baseUrlOptional")}
          help={t(props.provider.kind === "openai_compatible" ? "ownServerHelp" : "baseUrlHelp")}
          error={fieldErrors().baseUrl}
        >
          <Input
            type="url"
            value={baseUrl()}
            required={props.provider.kind === "openai_compatible"}
            maxLength={500}
            onInput={(event) => setBaseUrl(event.currentTarget.value)}
          />
        </Field>
      </Show>
      <Field
        label={t("apiKey")}
        help={
          props.provider.keyLast4 === null
            ? t("apiKeyHelp")
            : t("apiKeyKept", { last4: `••••${props.provider.keyLast4}` })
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
      <Show when={!listed()}>
        <Field label={t("chatModel")} help={t("modelNeeded")} error={fieldErrors().chatModel}>
          <Input
            value={chatModel()}
            required
            maxLength={200}
            onInput={(event) => setChatModel(event.currentTarget.value)}
          />
        </Field>
      </Show>
      <Show
        when={listed()}
        fallback={
          <Field label={t("embeddingModelOptional")} help={t("embeddingModelHelp")}>
            <Input
              value={embeddingModel()}
              maxLength={200}
              onInput={(event) => setEmbeddingModel(event.currentTarget.value)}
            />
          </Field>
        }
      >
        <Show when={embedders().length > 0}>
          <Select
            label={t("embeddingModel")}
            help={t("embeddingModelHelp")}
            options={[{ value: "", label: t("noProvider") }, ...embedders()]}
            value={embeddingModel()}
            onChange={setEmbeddingModel}
          />
        </Show>
      </Show>
      <Refusal text={error()} />
      <div class="ai-form-actions">
        <Button type="submit" variant="primary" loading={busy()}>
          {t("saveProvider")}
        </Button>
        <Button type="button" variant="ghost" disabled={busy()} onClick={props.onCancel}>
          {t("cancel")}
        </Button>
      </div>
    </form>
  )
}

/** The models a picker offers; the one in use stays there when the provider lists it no more. */
const modelOptions = (
  provider: ProviderView,
  use: ProviderView["models"][number]["use"],
  current: string,
): ReadonlyArray<Option> => {
  const listed = provider.models.filter((model) => model.use === use)
  const gone = current !== "" && !listed.some((model) => model.id === current)
  return [...(gone ? [{ id: current, name: current }] : []), ...listed].map((model) => ({
    value: model.id,
    label: model.name,
    ...(model.name === model.id ? {} : { description: model.id }),
  }))
}

const modelName = (provider: ProviderView) =>
  provider.models.find((model) => model.id === provider.chatModel)?.name ?? provider.chatModel

const ProviderRow = (props: {
  readonly provider: ProviderView
  /** The provider's name, told apart from others of the same name. */
  readonly name: string
  /** It answers the workspace's questions. */
  readonly answers: boolean
  readonly onChange: () => void
  /** The row went with its provider while it held the focus. */
  readonly onGone: () => void
}) => {
  const { context, t } = useAssistant()
  const [editing, setEditing] = createSignal(false)
  const [testing, setTesting] = createSignal(false)
  const [picking, setPicking] = createSignal(false)
  let editButton: HTMLButtonElement | undefined
  let row: HTMLElement | undefined
  // Deleted, it takes the button that had the focus with it. Gone before the question has closed,
  // the dialog finds the next row itself.
  onCleanup(() => row?.contains(document.activeElement) === true && props.onGone())
  /** Back to the row, the focus on the button the form was opened with. */
  const closeEdit = () => {
    setEditing(false)
    editButton?.focus()
  }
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
  /** The picked model is tried before it answers anyone: the row then says whether it works. */
  const pick = async (chatModel: string | undefined) => {
    if (chatModel === undefined || chatModel === props.provider.chatModel) return
    setPicking(true)
    try {
      const saved = await context.api.json<ProviderView>(
        "PATCH",
        `/admin/providers/${props.provider.id}`,
        { chatModel },
      )
      context.toast(
        saved.status === "ok"
          ? {
              title: t(props.answers ? "answersFrom" : "notDefaultYet", {
                model: modelName(saved),
              }),
              tone: "success",
            }
          : {
              title: t("testFailed"),
              ...(saved.lastTestError === null ? {} : { description: saved.lastTestError }),
              tone: "error",
            },
      )
    } catch (error) {
      context.toast({
        title: t("settingsNotSaved"),
        description: refusal(error, t).text,
        tone: "error",
      })
    } finally {
      setPicking(false)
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
  const kindName = () =>
    t(KINDS.find((kind) => kind.value === props.provider.kind)?.label ?? "kindCompatible")
  return (
    <li ref={(element) => (row = element)}>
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
            {[
              ...(props.name === kindName() ? [] : [kindName()]),
              ...(props.provider.models.length === 0 && props.provider.chatModel !== ""
                ? [props.provider.chatModel]
                : []),
              props.provider.keyLast4 === null
                ? t("noKey")
                : `${t("key")} ••••${props.provider.keyLast4}`,
            ].join(" · ")}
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
              <Show when={props.provider.models.length > 0}>
                <Combobox
                  class="ai-model"
                  label={t("modelOf", { name: props.name })}
                  hideLabel
                  size="sm"
                  placeholder={t("chooseModel")}
                  options={modelOptions(props.provider, "chat", props.provider.chatModel)}
                  value={props.provider.chatModel}
                  disabled={picking()}
                  onChange={(value) => void pick(value)}
                />
              </Show>
              <Button
                size="sm"
                variant="secondary"
                loading={testing() || picking()}
                aria-label={t("testProvider", { name: props.name })}
                onClick={() => void test()}
              >
                {t("test")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                ref={(element: HTMLButtonElement) => (editButton = element)}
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
          <EditProvider
            provider={props.provider}
            onDone={() => {
              closeEdit()
              props.onChange()
            }}
            onCancel={closeEdit}
          />
        </Show>
      </SettingsRow>
    </li>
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
    // A narrow screen scrolls it sideways: a stop of its own, so the keyboard scrolls it too.
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
    <section class="ai-table-wrap" aria-label={props.title} tabIndex={0}>
      <table class="ai-table">
        {/* The first column's header names the table; the caption says it to screen readers. */}
        <caption>{props.title}</caption>
        <thead>
          <tr>
            <th scope="col">{props.title}</th>
            <th scope="col" class="ai-num">
              {t("calls")}
            </th>
            <th scope="col" class="ai-num">
              {t("tokens")}
            </th>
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
    </section>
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
  /** After a provider changed: the first that works answers and turns AI on, a deleted one stops. */
  const refresh = async () => {
    void context.queryClient.invalidateQueries({ queryKey: keys.providers })
    void context.queryClient.invalidateQueries({ queryKey: keys.availability })
    const { data } = await settings().refetch()
    if (data === undefined) return undefined
    setStored(draftOf(data))
    setForm({
      enabled: data.enabled,
      defaultProviderId: data.defaultProviderId,
      embeddingProviderId: data.embeddingProviderId,
    })
    return data
  }
  const [adding, setAdding] = createSignal(false)
  let addButton: HTMLButtonElement | undefined
  const closeAdd = () => {
    setAdding(false)
    addButton?.focus()
  }
  const added = async (provider: ProviderView) => {
    context.queryClient.setQueryData<ReadonlyArray<ProviderView>>(keys.providers, (now = []) => [
      ...now.filter((other) => other.id !== provider.id),
      provider,
    ])
    closeAdd()
    const now = await refresh()
    if (provider.status !== "ok") {
      context.toast({
        title: t("providerNotWorking"),
        ...(provider.lastTestError === null ? {} : { description: provider.lastTestError }),
        tone: "error",
      })
      return
    }
    const answers = now?.enabled === true && now.defaultProviderId === provider.id
    context.toast({
      title: t("providerConnected"),
      description: t(answers ? "answersFrom" : "notDefaultYet", { model: modelName(provider) }),
      tone: "success",
      ...(answers
        ? { action: { label: t("startChatting"), onClick: () => context.panels.open("chat") } }
        : {}),
    })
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
  const providerOptions = (empty: Word, offered = list()) => [
    { value: "", label: t(empty) },
    ...offered.map((provider) => ({
      value: provider.id,
      label: names().get(provider.id) ?? provider.name,
    })),
  ]
  const usageRows = (rows: Usage["byFeature"], label: (key: string | null) => string) =>
    rows.map((row) => ({ label: label(row.key), calls: row.calls, tokens: row.input + row.output }))
  const featureName = (key: string | null) => {
    const feature = FEATURES.find((entry) => entry.key === key)
    if (feature !== undefined) return t(feature.label)
    return key === "embedding"
      ? t("usageEmbedding")
      : key === "connection_test"
        ? t("usageConnectionTests")
        : (key ?? "—")
  }
  return (
    <div class="ai-settings">
      {/* Without a provider the page starts with a form: until that is known nothing is drawn that
          it would push down. */}
      <Show
        when={!providers().isPending}
        fallback={
          <>
            <Skeleton class="h-32 w-full" />
            <Skeleton class="h-64 w-full" />
          </>
        }
      >
        <Show when={providers().data !== undefined && !working()}>
          <Banner tone="info" title={t("connectTitle")}>
            {t("connectDescription")}
          </Banner>
        </Show>
        <SettingsSection
          title={t("providers")}
          description={t("providersDescription")}
          action={
            <Show when={list().length > 0 && !adding()}>
              <Button
                ref={(element: HTMLButtonElement) => (addButton = element)}
                size="sm"
                variant="secondary"
                onClick={() => setAdding(true)}
              >
                {t("addProvider")}
              </Button>
            </Show>
          }
        >
          <ul class="divide-y divide-hairline empty:hidden">
            <For each={list()}>
              {(provider) => (
                <ProviderRow
                  provider={provider}
                  name={names().get(provider.id) ?? provider.name}
                  answers={provider.id === form.defaultProviderId}
                  onGone={() => addButton?.focus()}
                  onChange={() => void refresh()}
                />
              )}
            </For>
          </ul>
          <Show when={adding() || providers().data?.length === 0}>
            <SettingsRow label={t("addProvider")} description={t("addProviderHelp")} stacked>
              <AddProvider
                takesFocus={adding()}
                onAdded={(provider) => void added(provider)}
                {...(list().length > 0 ? { onCancel: closeAdd } : {})}
              />
            </SettingsRow>
          </Show>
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
              options={providerOptions(
                "noEmbedding",
                list().filter((provider) => provider.embeddingModel !== ""),
              )}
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
          <SettingsSection
            title={t("budget")}
            description={t("budgetDescription")}
            footer={
              <Button type="submit" variant="primary" loading={saving()} disabled={!loaded()}>
                {t("save")}
              </Button>
            }
          >
            {/* A number names itself, with its help under it, as the workspace's own limits do. */}
            <div class="px-4 py-3">
              <NumberField
                label={t("monthlyBudget")}
                help={t("monthlyBudgetHelp")}
                class="sm:max-w-md"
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
                class="sm:max-w-md"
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
            <div class="flex w-full min-w-0 flex-col gap-3">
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
              <div class="ai-usage-tables">
                <UsageTable
                  title={t("byFeature")}
                  rows={usageRows(usage().data?.byFeature ?? [], featureName)}
                />
                <UsageTable
                  title={t("byPerson")}
                  rows={usageRows(usage().data?.byPerson ?? [], (key) => key ?? t("nobody"))}
                />
                <UsageTable
                  title={t("byProvider")}
                  rows={usageRows(
                    usage().data?.byProvider ?? [],
                    (key) =>
                      list().find((provider) => provider.id === key)?.name ?? t("removedProvider"),
                  )}
                />
              </div>
            </div>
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
      </Show>
    </div>
  )
}

export default solid(Admin)
