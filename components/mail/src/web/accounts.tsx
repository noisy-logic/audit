/**
 * Mail accounts: connecting one (settings found from the address, confirmed when they came from
 * DNS, or typed in, then tested before anything is kept), and each account's name, signature,
 * pictures, servers and removal after a plain explanation. Also the person's settings panel.
 */
import type { SettingsPanelProps } from "@audit/component-sdk/web"
import { Button } from "@audit/kit/button"
import { Badge } from "@audit/kit/badge"
import { ErrorState } from "@audit/kit/empty"
import { Field, Input, Textarea } from "@audit/kit/field"
import { Select } from "@audit/kit/select"
import { SettingsRow, SettingsSection } from "@audit/kit/settings"
import { Skeleton } from "@audit/kit/skeleton"
import {
  ArrowLeft,
  CircleAlert,
  CircleCheck,
  KeyRound,
  MailPlus,
  RefreshCw,
  ServerCog,
  ShieldAlert,
  Trash2,
  TriangleAlert,
} from "lucide-solid"
import {
  createEffect,
  createSignal,
  createUniqueId,
  For,
  type JSX,
  on,
  onCleanup,
  Show,
} from "solid-js"
import { ApiError, keys, request, send } from "./api.ts"
import { createQuery, useMail } from "./app.tsx"
import { ADDRESS, relativeTime } from "./format.ts"
import type { TextKey, Translate } from "./i18n.ts"
import { DEFAULT_PREFERENCES, preferences } from "./live.ts"
import {
  APP_PASSWORD_HELP,
  connectErrorText,
  discoveryQuery,
  errorText,
  IMAP_PORTS,
  SMTP_PORTS,
} from "./model.ts"
import type { Account, Discovery, Endpoint } from "./types.ts"

type Tone = "info" | "success" | "warning" | "danger"

const Notice = (props: {
  readonly tone?: Tone
  readonly icon: typeof CircleAlert
  readonly title: string
  readonly children?: JSX.Element
}) => (
  <div
    class="mail-notice"
    data-tone={props.tone ?? "info"}
    role={props.tone === "danger" || props.tone === "warning" ? "alert" : "status"}
  >
    <props.icon size={16} aria-hidden="true" />
    <div class="mail-notice-text">
      <p class="mail-notice-title">{props.title}</p>
      <Show when={props.children}>
        <div class="mail-muted">{props.children}</div>
      </Show>
    </div>
  </div>
)

const ServerFields = (props: {
  readonly imap: Endpoint
  readonly smtp: Endpoint
  readonly onImap: (value: Endpoint) => void
  readonly onSmtp: (value: Endpoint) => void
  readonly errors: Readonly<Record<string, string>>
}) => {
  const { t } = useMail()
  return (
    <div class="mail-servers">
      <Field label={t("imapServer")} error={props.errors["imap"]}>
        <Input
          value={props.imap.host}
          autocapitalize="none"
          spellcheck={false}
          placeholder="imap.example.com"
          onInput={(event) => props.onImap({ ...props.imap, host: event.currentTarget.value })}
        />
      </Field>
      <Select
        label={t("imapPort")}
        options={IMAP_PORTS}
        value={String(props.imap.port)}
        onChange={(value) => props.onImap({ ...props.imap, port: Number(value) })}
      />
      <Field label={t("smtpServer")} error={props.errors["smtp"]}>
        <Input
          value={props.smtp.host}
          autocapitalize="none"
          spellcheck={false}
          placeholder="smtp.example.com"
          onInput={(event) => props.onSmtp({ ...props.smtp, host: event.currentTarget.value })}
        />
      </Field>
      <Select
        label={t("smtpPort")}
        options={SMTP_PORTS}
        value={String(props.smtp.port)}
        onChange={(value) => props.onSmtp({ ...props.smtp, port: Number(value) })}
      />
    </div>
  )
}

/** What is known about the address's provider, and whether a password can work. */
const ProviderHint = (props: { readonly discovery: Discovery | null; readonly email: string }) => {
  const { t } = useMail()
  return (
    <Show
      when={props.discovery}
      fallback={
        <Notice
          icon={ServerCog}
          title={t("noSettingsFound", { domain: props.email.split("@")[1] ?? "" })}
        >
          {t("noSettingsFoundBody")}
        </Notice>
      }
    >
      {(found) => {
        const settings = () => found().settings
        return (
          <Show
            when={settings().passwords !== "oauth-only"}
            fallback={
              <Notice
                tone="danger"
                icon={ShieldAlert}
                title={t("oauthOnlyTitle", { provider: settings().name })}
              >
                {t("oauthOnlyBody")}
              </Notice>
            }
          >
            <Show
              when={settings().passwords !== "app-password"}
              fallback={
                <Notice
                  tone="warning"
                  icon={KeyRound}
                  title={t("appPasswordTitle", { provider: settings().name })}
                >
                  {t("appPasswordBody")}{" "}
                  <Show when={APP_PASSWORD_HELP[settings().id]}>
                    {(help) => (
                      <a class="mail-link" href={help()} target="_blank" rel="noopener noreferrer">
                        {t("appPasswordHow", { provider: settings().name })}
                      </a>
                    )}
                  </Show>
                </Notice>
              }
            >
              <Show
                when={found().source !== "srv"}
                fallback={
                  <Notice icon={ServerCog} title={t("srvFound")}>
                    {t("srvFoundBody")}
                  </Notice>
                }
              >
                <Notice
                  tone="success"
                  icon={CircleCheck}
                  title={t("settingsFound", { provider: settings().name })}
                >
                  {t("settingsFoundBody")}
                </Notice>
              </Show>
            </Show>
          </Show>
        )
      }}
    </Show>
  )
}

/** The checks of a form, in Mail's words: each error under its field. */
const checkFields = (
  t: Translate,
  fields: ReadonlyArray<{
    readonly key: string
    readonly label: string
    readonly value: string
    readonly email?: boolean
  }>,
): Record<string, string> => {
  const errors: Record<string, string> = {}
  for (const field of fields) {
    const value = field.value.trim()
    if (value === "") errors[field.key] = t("fieldMissing", { label: field.label })
    else if (field.email === true && !ADDRESS.test(value)) errors[field.key] = t("fieldEmail")
  }
  return errors
}

/** Connecting an account: address and password first, servers when needed. */
const ConnectForm = (props: {
  readonly onConnected: (account: Account) => void
  readonly onCancel?: () => void
}) => {
  const { context, host, t } = useMail()
  const [email, setEmail] = createSignal("")
  const [password, setPassword] = createSignal("")
  const [name, setName] = createSignal(context.user?.name ?? "")
  const [manualChosen, setManual] = createSignal(false)
  const [username, setUsername] = createSignal("")
  const [imapTyped, setImap] = createSignal<Endpoint | null>(null)
  const [smtpTyped, setSmtp] = createSignal<Endpoint | null>(null)
  const [toConfirm, setConfirming] = createSignal<{ email: string; found: Discovery } | null>(null)
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string | null>(null)
  const [errors, setErrors] = createSignal<Record<string, string>>({})
  // The address settings are looked up for, a moment after typing stops.
  const [lookup, setLookup] = createSignal("")
  const typed = () => email().trim()
  let timer = 0
  createEffect(
    on(typed, (text) => {
      clearTimeout(timer)
      timer = window.setTimeout(() => setLookup(ADDRESS.test(text) ? text : ""), 400)
    }),
  )
  onCleanup(() => clearTimeout(timer))
  const found = createQuery(context, () => discoveryQuery(host, lookup()))
  const discovery = (): Discovery | null | undefined =>
    lookup() === typed() && found().isSuccess ? (found().data ?? null) : undefined
  const manual = () => manualChosen() || discovery() === null
  const imap = () => imapTyped() ?? discovery()?.settings.imap ?? { host: "", port: 993 }
  const smtp = () => smtpTyped() ?? discovery()?.settings.smtp ?? { host: "", port: 465 }
  const confirming = () => {
    const pending = toConfirm()
    return pending?.email === typed() ? pending.found : null
  }
  const blocked = () => discovery()?.settings.passwords === "oauth-only"
  let usernameInput: HTMLInputElement | undefined
  const chooseManual = () => {
    setManual(true)
    queueMicrotask(() => usernameInput?.focus())
  }
  const connect = async (servers: { imap: Endpoint; smtp: Endpoint } | null) => {
    setBusy(true)
    setError(null)
    try {
      const { account } = await send<{ account: Account }>(host, "POST", "/accounts", {
        email: typed(),
        password: password(),
        ...(name().trim() === "" ? {} : { displayName: name().trim() }),
        ...(manual() && username().trim() !== "" ? { username: username().trim() } : {}),
        ...(servers === null ? {} : { imap: servers.imap, smtp: servers.smtp }),
      })
      await context.queryClient.invalidateQueries({ queryKey: keys.accounts })
      host.toast.success(t("connected", { email: account.email }))
      props.onConnected(account)
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === "confirm_settings") {
        const suggested =
          discovery() ??
          (await request<{ result: Discovery | null }>(
            host,
            `/discovery?email=${encodeURIComponent(typed())}`,
          )
            .then(({ result }) => result)
            .catch(() => null))
        if (suggested !== null) {
          setConfirming({ email: typed(), found: suggested })
          return
        }
      }
      if (failure instanceof ApiError && failure.code === "settings_required") setManual(true)
      setError(
        connectErrorText(failure, t, { imap: imap().host, smtp: smtp().host }, discovery() ?? null),
      )
    } finally {
      setBusy(false)
    }
  }
  const submit = (event: SubmitEvent) => {
    event.preventDefault()
    if (blocked()) return
    const next = checkFields(t, [
      { key: "email", label: t("emailAddress"), value: email(), email: true },
      { key: "password", label: t("password"), value: password() },
      ...(manual()
        ? [
            { key: "imap", label: t("imapServer"), value: imap().host },
            { key: "smtp", label: t("smtpServer"), value: smtp().host },
          ]
        : []),
    ])
    setErrors(next)
    if (Object.values(next).some((message) => message !== "")) {
      const form = event.currentTarget as HTMLFormElement
      queueMicrotask(() => form.querySelector<HTMLElement>("[aria-invalid='true']")?.focus())
      return
    }
    void connect(
      manual()
        ? {
            imap: { ...imap(), host: imap().host.trim() },
            smtp: { ...smtp(), host: smtp().host.trim() },
          }
        : null,
    )
  }
  return (
    <Show
      when={confirming()}
      fallback={
        <form class="mail-form" onSubmit={submit} novalidate aria-busy={busy()}>
          <Field label={t("emailAddress")} error={errors()["email"]}>
            <Input
              type="email"
              autocomplete="username"
              value={email()}
              onInput={(event) => {
                setErrors((current) => ({ ...current, email: "" }))
                setEmail(event.currentTarget.value)
              }}
            />
          </Field>
          <Show when={ADDRESS.test(typed()) && discovery() !== undefined}>
            <ProviderHint discovery={discovery() ?? null} email={typed()} />
          </Show>
          <Field
            label={
              discovery()?.settings.passwords === "app-password" ? t("appPassword") : t("password")
            }
            help={t("passwordKept")}
            error={errors()["password"]}
          >
            <Input
              type="password"
              autocomplete="current-password"
              disabled={blocked()}
              value={password()}
              onInput={(event) => {
                setErrors((current) => ({ ...current, password: "" }))
                setPassword(event.currentTarget.value)
              }}
            />
          </Field>
          <Field label={t("yourName")} help={t("yourNameHelp")}>
            <Input
              value={name()}
              maxLength={200}
              onInput={(event) => setName(event.currentTarget.value)}
            />
          </Field>
          <Show
            when={manual()}
            fallback={
              <button type="button" class="mail-text-button" onClick={chooseManual}>
                {t("enterServers")}
              </button>
            }
          >
            <fieldset class="mail-fieldset">
              <legend class="mail-legend">{t("servers")}</legend>
              <Field label={t("username")} help={t("usernameHelp")}>
                <Input
                  ref={(node) => (usernameInput = node)}
                  value={username()}
                  placeholder={email()}
                  autocapitalize="none"
                  onInput={(event) => setUsername(event.currentTarget.value)}
                />
              </Field>
              <ServerFields
                imap={imap()}
                smtp={smtp()}
                onImap={setImap}
                onSmtp={setSmtp}
                errors={errors()}
              />
              <p class="mail-muted">{t("encryptedOnly")}</p>
            </fieldset>
          </Show>
          <Show when={error()}>
            <p class="mail-error" role="alert">
              <CircleAlert size={16} aria-hidden="true" />
              {error()}
            </p>
          </Show>
          <div class="mail-form-actions">
            <Button type="submit" variant="primary" loading={busy()} disabled={blocked()}>
              {busy() ? t("testing") : t("connect")}
            </Button>
            <Show when={props.onCancel}>
              {(cancel) => (
                <Button variant="ghost" disabled={busy()} onClick={() => cancel()()}>
                  {t("cancel")}
                </Button>
              )}
            </Show>
            <Show when={busy()}>
              <output class="mail-muted">{t("testingBody")}</output>
            </Show>
          </div>
        </form>
      }
    >
      {(servers) => (
        <div class="mail-form">
          <Notice tone="warning" icon={TriangleAlert} title={t("confirmTitle")}>
            {t("confirmBody")}
          </Notice>
          <dl class="mail-details">
            <div class="mail-details-row">
              <dt>{t("imapServer")}</dt>
              <dd>
                {servers().settings.imap.host}:{servers().settings.imap.port}
              </dd>
            </div>
            <div class="mail-details-row">
              <dt>{t("smtpServer")}</dt>
              <dd>
                {servers().settings.smtp.host}:{servers().settings.smtp.port}
              </dd>
            </div>
          </dl>
          <Show when={error()}>
            <p class="mail-error" role="alert">
              {error()}
            </p>
          </Show>
          <div class="mail-form-actions">
            <Button
              variant="primary"
              loading={busy()}
              onClick={() =>
                void connect({ imap: servers().settings.imap, smtp: servers().settings.smtp })
              }
            >
              {busy() ? t("testing") : t("useTheseServers")}
            </Button>
            <Button
              variant="secondary"
              disabled={busy()}
              onClick={() => {
                setImap(servers().settings.imap)
                setSmtp(servers().settings.smtp)
                setConfirming(null)
                chooseManual()
              }}
            >
              {t("enterServersMyself")}
            </Button>
          </div>
        </div>
      )}
    </Show>
  )
}

/** A card with its title above and its body below, named by its title. */
const Card = (props: {
  readonly title: string
  readonly description?: JSX.Element
  readonly children: JSX.Element
  readonly footer?: JSX.Element
}) => {
  const id = createUniqueId()
  return (
    <section class="mail-card" aria-labelledby={id}>
      <header class="mail-card-head">
        <h2 id={id} class="mail-card-title" dir="auto">
          {props.title}
        </h2>
        <Show when={props.description}>
          <div class="mail-card-description">{props.description}</div>
        </Show>
      </header>
      <div class="mail-card-body">{props.children}</div>
      <Show when={props.footer}>
        <footer class="mail-card-foot">{props.footer}</footer>
      </Show>
    </section>
  )
}

const AccountCard = (props: { readonly account: Account }) => {
  const { context, host, t } = useMail()
  const account = () => props.account
  const [name, setName] = createSignal(account().displayName)
  const [signature, setSignature] = createSignal(account().signature)
  const [images, setImages] = createSignal(account().remoteImages)
  const [servers, setServers] = createSignal(false)
  const [username, setUsername] = createSignal(account().username)
  const [imap, setImap] = createSignal<Endpoint>({
    host: account().imap.host,
    port: account().imap.port,
  })
  const [smtp, setSmtp] = createSignal<Endpoint>({
    host: account().smtp.host,
    port: account().smtp.port,
  })
  const [password, setPassword] = createSignal("")
  const [saving, setSaving] = createSignal(false)
  const [error, setError] = createSignal<string | null>(null)
  const [errors, setErrors] = createSignal<Record<string, string>>({})
  const hostChanged = () =>
    imap().host.trim() !== account().imap.host || smtp().host.trim() !== account().smtp.host
  const connectionChanged = () =>
    password() !== "" ||
    username().trim() !== account().username ||
    hostChanged() ||
    imap().port !== account().imap.port ||
    smtp().port !== account().smtp.port
  const changed = () =>
    connectionChanged() ||
    name() !== account().displayName ||
    signature() !== account().signature ||
    images() !== account().remoteImages
  const save = async (event: SubmitEvent) => {
    event.preventDefault()
    const next = checkFields(t, [
      ...(servers()
        ? [
            { key: "imap", label: t("imapServer"), value: imap().host },
            { key: "smtp", label: t("smtpServer"), value: smtp().host },
          ]
        : []),
      ...(hostChanged() ? [{ key: "password", label: t("newPassword"), value: password() }] : []),
    ])
    setErrors(next)
    if (Object.keys(next).length > 0) return
    setSaving(true)
    setError(null)
    try {
      await send(host, "PATCH", `/accounts/${account().id}`, {
        ...(name() !== account().displayName ? { displayName: name() } : {}),
        ...(signature() !== account().signature ? { signature: signature() } : {}),
        ...(images() !== account().remoteImages ? { remoteImages: images() } : {}),
        ...(username().trim() !== account().username ? { username: username().trim() } : {}),
        ...(imap().host.trim() !== account().imap.host || imap().port !== account().imap.port
          ? { imap: { host: imap().host.trim(), port: imap().port } }
          : {}),
        ...(smtp().host.trim() !== account().smtp.host || smtp().port !== account().smtp.port
          ? { smtp: { host: smtp().host.trim(), port: smtp().port } }
          : {}),
        ...(password() === "" ? {} : { password: password() }),
      })
      setPassword("")
      await context.queryClient.invalidateQueries({ queryKey: keys.accounts })
      host.toast.success(t("accountSaved"))
    } catch (failure) {
      setError(connectErrorText(failure, t, { imap: imap().host, smtp: smtp().host }, null))
    } finally {
      setSaving(false)
    }
  }
  const remove = async () => {
    const sure = await context.confirm({
      title: t("removeTitle", { email: account().email }),
      description: t("removeBody"),
      confirmLabel: t("removeAccount"),
      danger: true,
    })
    if (!sure) return
    try {
      await send(host, "DELETE", `/accounts/${account().id}`)
      // Nothing of the account stays in this tab's cache.
      context.queryClient.removeQueries({
        queryKey: keys.all,
        predicate: (query) => query.queryKey[1] !== "accounts",
      })
      await context.queryClient.invalidateQueries({ queryKey: keys.accounts })
      host.toast.success(t("accountRemoved", { email: account().email }))
    } catch (failure) {
      host.toast.error(errorText(failure, t))
    }
  }
  const sync = () =>
    void send(host, "POST", `/accounts/${account().id}/sync`).then(
      () => host.toast.success(t("syncStarted")),
      () => host.toast.error(t("syncFailed")),
    )
  const formId = createUniqueId()
  return (
    <Card
      title={account().email}
      description={
        <span class="mail-account-state">
          <Show
            when={account().state === "ok"}
            fallback={
              <Badge tone="danger">{t(`stateShort_${account().state}` satisfies TextKey)}</Badge>
            }
          >
            <Badge tone="success">{t("stateOk")}</Badge>
            <span class="mail-muted">
              {account().lastSyncAt === null
                ? t("firstSync")
                : t("syncedAgo", {
                    when: relativeTime(account().lastSyncAt ?? "", context.locale),
                  })}
            </span>
          </Show>
        </span>
      }
      footer={
        <>
          <Button variant="secondary" size="sm" icon={RefreshCw} onClick={sync}>
            {t("syncNow")}
          </Button>
          <Button variant="secondary-destructive" size="sm" onClick={() => void remove()}>
            {t("removeAccount")}
          </Button>
          <span class="mail-grow" />
          <Button
            type="submit"
            form={formId}
            variant="primary"
            disabled={!changed()}
            loading={saving()}
          >
            {saving() && connectionChanged() ? t("testing") : t("save")}
          </Button>
        </>
      }
    >
      <form id={formId} class="mail-form" novalidate onSubmit={(event) => void save(event)}>
        <Show when={account().state !== "ok"}>
          <Notice
            tone="danger"
            icon={CircleAlert}
            title={t(`state_${account().state}` satisfies TextKey)}
          >
            <p>{t(`stateHelp_${account().state}` satisfies TextKey)}</p>
            <Show when={account().lastError}>
              <p>{t("serverSaid", { message: account().lastError ?? "" })}</p>
            </Show>
          </Notice>
        </Show>
        <Show when={account().deletesPermanently === false}>
          <Notice icon={Trash2} title={t("marksDeletedOnlyTitle")}>
            {t("marksDeletedOnly")}
          </Notice>
        </Show>
        <Field label={t("yourName")}>
          <Input
            value={name()}
            maxLength={200}
            onInput={(event) => setName(event.currentTarget.value)}
          />
        </Field>
        <Field label={t("signature")} help={t("signatureHelp")}>
          <Textarea
            value={signature()}
            maxLength={2000}
            rows={3}
            onInput={(event) => setSignature(event.currentTarget.value)}
          />
        </Field>
        <Select
          label={t("remoteImagesSetting")}
          help={t("remoteImagesHelp")}
          options={[
            { value: "ask", label: t("imagesAsk") },
            { value: "always", label: t("imagesAlwaysAll") },
          ]}
          value={images()}
          onChange={(value) => setImages(value === "always" ? "always" : "ask")}
        />
        <Show
          when={servers()}
          fallback={
            <div>
              <Button
                variant="secondary"
                size="sm"
                icon={ServerCog}
                onClick={() => setServers(true)}
              >
                {t("changeServers")}
              </Button>
            </div>
          }
        >
          <fieldset class="mail-fieldset">
            <legend class="mail-legend">{t("servers")}</legend>
            <Field label={t("username")}>
              <Input
                value={username()}
                autocapitalize="none"
                onInput={(event) => setUsername(event.currentTarget.value)}
              />
            </Field>
            <ServerFields
              imap={imap()}
              smtp={smtp()}
              onImap={setImap}
              onSmtp={setSmtp}
              errors={errors()}
            />
            <Field
              label={t("newPassword")}
              required={hostChanged()}
              help={hostChanged() ? t("passwordRequired") : t("newPasswordHelp")}
              error={errors()["password"]}
            >
              <Input
                type="password"
                autocomplete="new-password"
                value={password()}
                onInput={(event) => setPassword(event.currentTarget.value)}
              />
            </Field>
          </fieldset>
        </Show>
        <Show when={error()}>
          <p class="mail-error" role="alert">
            <CircleAlert size={16} aria-hidden="true" />
            {error()}
          </p>
        </Show>
      </form>
    </Card>
  )
}

/** `/accounts`: the person's accounts, or connecting the first one. */
export const AccountsScreen = () => {
  const { context, t, accounts } = useMail()
  const [adding, setAdding] = createSignal(false)
  const list = () => accounts().data?.accounts ?? []
  const first = () => accounts().data !== undefined && list().length === 0
  return (
    <div class="mail-accounts">
      <Show
        when={accounts().data}
        fallback={
          <Show when={accounts().isError} fallback={<Skeleton class="x:h-64 x:w-full" />}>
            <ErrorState
              title={t("mailFailed")}
              description={errorText(accounts().error, t)}
              onRetry={() => void accounts().refetch()}
            />
          </Show>
        }
      >
        <Show when={list().length > 0}>
          <div class="mail-accounts-actions">
            <Button variant="secondary" icon={ArrowLeft} onClick={() => context.navigate("/")}>
              {t("backToMail")}
            </Button>
            <Show when={!adding()}>
              <Button variant="primary" icon={MailPlus} onClick={() => setAdding(true)}>
                {t("addAccount")}
              </Button>
            </Show>
          </div>
        </Show>
        <Show when={first() || adding()}>
          <Card
            title={first() ? t("welcomeTitle") : t("connectTitle")}
            description={first() ? t("welcomeBody") : t("connectDescription")}
          >
            <ConnectForm
              onConnected={() => {
                // Not added from the list: this was the first account, and its mail comes next.
                if (!adding()) context.navigate("/")
                setAdding(false)
              }}
              {...(first() ? {} : { onCancel: () => setAdding(false) })}
            />
          </Card>
        </Show>
        <For each={list()}>{(account) => <AccountCard account={account} />}</For>
        <p class="mail-muted mail-privacy">{t("privacyNote")}</p>
      </Show>
    </div>
  )
}

/** The person's settings: how the list reads, and where the accounts are. */
export const SettingsPanel = (_props: SettingsPanelProps) => {
  const { context, t, accounts } = useMail()
  const [prefs, setPrefs] = createSignal(preferences.get())
  onCleanup(preferences.subscribe(() => setPrefs(preferences.get())))
  return (
    <div class="mail-settings">
      <SettingsSection title={t("accounts")} description={t("accountsDescription")}>
        <For each={accounts().data?.accounts ?? []}>
          {(account) => (
            <SettingsRow
              label={account.email}
              description={
                account.state === "ok"
                  ? t("stateOk")
                  : t(`stateShort_${account.state}` satisfies TextKey)
              }
            >
              <Button variant="secondary" size="sm" onClick={() => context.navigate("/accounts")}>
                {t("changeServers")}
              </Button>
            </SettingsRow>
          )}
        </For>
        <SettingsRow label={t("addAccount")} description={t("connectDescription")}>
          <Button
            variant="secondary"
            size="sm"
            icon={MailPlus}
            onClick={() => context.navigate("/accounts")}
          >
            {t("addAccount")}
          </Button>
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title={t("viewOptions")}>
        <SettingsRow label={t("listShows")}>
          <Select
            label={t("listShows")}
            hideLabel
            size="sm"
            options={[
              { value: "threads", label: t("conversations") },
              { value: "messages", label: t("messages") },
            ]}
            value={prefs().threads ? "threads" : "messages"}
            onChange={(value) => preferences.update({ threads: value === "threads" })}
          />
        </SettingsRow>
        <SettingsRow label={t("density")}>
          <Select
            label={t("density")}
            hideLabel
            size="sm"
            options={[
              { value: "comfortable", label: t("comfortable") },
              { value: "compact", label: t("compact") },
            ]}
            value={prefs().density}
            onChange={(value) =>
              preferences.update({
                density: value === "compact" ? "compact" : DEFAULT_PREFERENCES.density,
              })
            }
          />
        </SettingsRow>
        <SettingsRow label={t("readingPane")}>
          <Select
            label={t("readingPane")}
            hideLabel
            size="sm"
            options={[
              { value: "right", label: t("paneRight") },
              { value: "off", label: t("paneOff") },
            ]}
            value={prefs().pane}
            onChange={(value) => preferences.update({ pane: value === "off" ? "off" : "right" })}
          />
        </SettingsRow>
      </SettingsSection>
    </div>
  )
}
