/**
 * Mail accounts: connecting one (settings found from the address, confirmed when they came from
 * DNS, or typed in), and each account's name, signature, images, servers and removal.
 */
import { LoadingRows, PageHeader, SettingsCard, useHost } from "@audit/component-sdk/web"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@audit/ui/alert-dialog.tsx"
import { Badge } from "@audit/ui/badge.tsx"
import { Button } from "@audit/ui/button.tsx"
import {
  checkForm,
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@audit/ui/field.tsx"
import { Input } from "@audit/ui/input.tsx"
import { Select } from "@audit/ui/select.tsx"
import { Spinner } from "@audit/ui/spinner.tsx"
import { Textarea } from "@audit/ui/textarea.tsx"
import { useQuery, useQueryClient } from "@tanstack/react-query"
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
} from "lucide-react"
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from "react"
import { ApiError, keys, request, send, useAccounts } from "./api.ts"
import { ADDRESS, relativeTime } from "./format.ts"
import { type TextKey, type Translate, useT } from "./i18n.ts"
import { useMailRealtime } from "./live.ts"
import { errorText } from "./reader.tsx"
import type { Account, Discovery, Endpoint } from "./types.ts"
import { Notice, PageLink } from "./ui.tsx"

const IMAP_PORTS = [
  { value: "993", label: "993 (TLS)" },
  { value: "143", label: "143 (STARTTLS)" },
]
const SMTP_PORTS = [
  { value: "465", label: "465 (TLS)" },
  { value: "587", label: "587 (STARTTLS)" },
]

const APP_PASSWORD_HELP: Readonly<Record<string, string>> = {
  gmail: "https://support.google.com/accounts/answer/185833",
}

/** A refused connection test in plain words: what failed and what to do. */
export const connectErrorText = (
  error: unknown,
  t: Translate,
  servers: { readonly imap: string; readonly smtp: string },
  provider: Discovery | null,
): string => {
  if (!(error instanceof ApiError)) return t("serverError")
  const [service, ...rest] = error.code.split("_")
  const code = rest.join("_")
  const host = service === "smtp" ? servers.smtp : servers.imap
  if ((service === "imap" || service === "smtp") && code !== "") {
    switch (code) {
      case "auth_failed":
        return provider?.settings.passwords === "app-password"
          ? t("authFailedAppPassword", { provider: provider.settings.name })
          : t("authFailed")
      case "unreachable":
        return t("unreachable", { host })
      case "tls_failed":
        return t("tlsFailed", { host })
      case "host_not_allowed":
        return t("hostNotAllowed", { host })
    }
  }
  switch (error.code) {
    case "network":
      return t("offline")
    case "exists":
      return t("accountExists")
    case "too_many_accounts":
      return t("tooManyAccounts")
    case "settings_required":
      return t("settingsRequired")
    case "password_required":
      return t("passwordRequired")
    case "busy":
      return t("busy")
  }
  return error.message === "" ? t("serverError") : error.message
}

/**
 * Our own check of a form with `noValidate`: the browser's rules in Mail's words, each error
 * under its field, focus on the first wrong one.
 */
interface FieldCheck {
  /** Checks the form and shows its errors; `true` when it may be sent. */
  readonly check: (form: HTMLFormElement) => boolean
  readonly clear: (id: string) => void
  /** The control's props and the error line below it. */
  readonly field: (id: string) => {
    readonly props: { readonly "aria-invalid"?: true; readonly "aria-describedby"?: string }
    readonly error: ReactNode
  }
}

const useFieldCheck = (): FieldCheck => {
  const { t } = useT()
  const [errors, setErrors] = useState<ReadonlyMap<string, string>>(new Map())
  return {
    check: (form: HTMLFormElement) => {
      const next = checkForm(form, (problem, { label }) =>
        problem === "missing"
          ? t("fieldMissing", { label })
          : problem === "email"
            ? t("fieldEmail")
            : t("fieldFormat", { label }),
      )
      setErrors(next)
      return next.size === 0
    },
    clear: (id: string) => {
      if (!errors.has(id)) return
      const next = new Map(errors)
      next.delete(id)
      setErrors(next)
    },
    field: (id: string) => {
      const error = errors.get(id)
      return error === undefined
        ? { props: {}, error: null }
        : {
            props: { "aria-invalid": true, "aria-describedby": `${id}-error` },
            error: <FieldError id={`${id}-error`}>{error}</FieldError>,
          }
    },
  }
}

function ServerFields({
  imap,
  smtp,
  onImap,
  onSmtp,
  check,
}: {
  readonly imap: Endpoint
  readonly smtp: Endpoint
  readonly onImap: (value: Endpoint) => void
  readonly onSmtp: (value: Endpoint) => void
  readonly check: FieldCheck
}) {
  const { t } = useT()
  const id = useId()
  const imapField = check.field(`${id}-imap`)
  const smtpField = check.field(`${id}-smtp`)
  return (
    <div className="x:grid x:gap-3 x:sm:grid-cols-[1fr_11rem]">
      <Field>
        <FieldLabel htmlFor={`${id}-imap`}>{t("imapServer")}</FieldLabel>
        <Input
          id={`${id}-imap`}
          value={imap.host}
          required
          autoCapitalize="none"
          spellCheck={false}
          placeholder="imap.example.com"
          {...imapField.props}
          onChange={(event) => {
            check.clear(`${id}-imap`)
            onImap({ ...imap, host: event.target.value })
          }}
        />
        {imapField.error}
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-imap-port`}>{t("imapPort")}</FieldLabel>
        <Select
          id={`${id}-imap-port`}
          options={IMAP_PORTS}
          value={String(imap.port)}
          onValueChange={(value) => onImap({ ...imap, port: Number(value) })}
          className="x:w-full"
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-smtp`}>{t("smtpServer")}</FieldLabel>
        <Input
          id={`${id}-smtp`}
          value={smtp.host}
          required
          autoCapitalize="none"
          spellCheck={false}
          placeholder="smtp.example.com"
          {...smtpField.props}
          onChange={(event) => {
            check.clear(`${id}-smtp`)
            onSmtp({ ...smtp, host: event.target.value })
          }}
        />
        {smtpField.error}
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-smtp-port`}>{t("smtpPort")}</FieldLabel>
        <Select
          id={`${id}-smtp-port`}
          options={SMTP_PORTS}
          value={String(smtp.port)}
          onValueChange={(value) => onSmtp({ ...smtp, port: Number(value) })}
          className="x:w-full"
        />
      </Field>
    </div>
  )
}

/** What is known about the address's provider, and whether a password can work. */
function ProviderHint({
  discovery,
  email,
}: {
  readonly discovery: Discovery | null
  readonly email: string
}) {
  const { t } = useT()
  if (discovery === null)
    return (
      <Notice icon={ServerCog} title={t("noSettingsFound", { domain: email.split("@")[1] ?? "" })}>
        {t("noSettingsFoundBody")}
      </Notice>
    )
  const { settings } = discovery
  if (settings.passwords === "oauth-only")
    return (
      <Notice
        tone="danger"
        announce="alert"
        icon={ShieldAlert}
        title={t("oauthOnlyTitle", { provider: settings.name })}
      >
        {t("oauthOnlyBody")}
      </Notice>
    )
  if (settings.passwords === "app-password") {
    const help = APP_PASSWORD_HELP[settings.id]
    return (
      <Notice
        tone="warning"
        icon={KeyRound}
        title={t("appPasswordTitle", { provider: settings.name })}
      >
        {t("appPasswordBody")}{" "}
        {help !== undefined && (
          <a
            href={help}
            target="_blank"
            rel="noopener noreferrer"
            className="x:text-link x:underline"
          >
            {t("appPasswordHow", { provider: settings.name })}
          </a>
        )}
      </Notice>
    )
  }
  if (discovery.source === "srv")
    return (
      <Notice icon={ServerCog} title={t("srvFound")}>
        {t("srvFoundBody")}
      </Notice>
    )
  return (
    <Notice icon={CircleCheck} title={t("settingsFound", { provider: settings.name })}>
      {t("settingsFoundBody")}
    </Notice>
  )
}

/** Connecting an account: address and password first, servers when needed. */
export function ConnectForm({
  onConnected,
  onCancel,
}: {
  readonly onConnected: (account: Account) => void
  readonly onCancel?: () => void
}) {
  const host = useHost()
  const client = useQueryClient()
  const { t } = useT()
  const id = useId()
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [name, setName] = useState(host.user.name)
  const [manualChosen, setManual] = useState(false)
  const [username, setUsername] = useState("")
  const [imapTyped, setImap] = useState<Endpoint | null>(null)
  const [smtpTyped, setSmtp] = useState<Endpoint | null>(null)
  // Servers to confirm, for the address they were found for.
  const [toConfirm, setConfirming] = useState<{ email: string; found: Discovery } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // The address settings are looked up for, a moment after typing stops.
  const [lookup, setLookup] = useState("")

  const typed = email.trim()
  const validEmail = ADDRESS.test(typed)
  useEffect(() => {
    const timer = setTimeout(() => setLookup(validEmail ? typed : ""), 400)
    return () => clearTimeout(timer)
  }, [typed, validEmail])
  const found = useQuery({
    queryKey: ["mail", "discovery", lookup],
    queryFn: async () =>
      (
        await request<{ result: Discovery | null }>(
          host,
          `/discovery?email=${encodeURIComponent(lookup)}`,
        )
      ).result,
    enabled: lookup !== "",
    staleTime: Infinity,
  })
  const discovery = lookup === typed && found.isSuccess ? found.data : undefined
  const manual = manualChosen || discovery === null
  const imap = imapTyped ?? discovery?.settings.imap ?? { host: "", port: 993 }
  const smtp = smtpTyped ?? discovery?.settings.smtp ?? { host: "", port: 465 }
  const confirming = toConfirm?.email === typed ? toConfirm.found : null
  // The button that asked for the server fields is gone once they show: focus moves to the first.
  const focusServers = useRef(false)
  const chooseManual = () => {
    focusServers.current = true
    setManual(true)
  }
  useEffect(() => {
    if (!manual || confirming !== null || !focusServers.current) return
    focusServers.current = false
    document.getElementById(`${id}-username`)?.focus()
  }, [confirming, id, manual])

  const blocked = discovery?.settings.passwords === "oauth-only"

  const connect = async (servers: { imap: Endpoint; smtp: Endpoint } | null) => {
    setBusy(true)
    setError(null)
    try {
      const { account } = await send<{ account: Account }>(host, "POST", "/accounts", {
        email: email.trim(),
        password,
        ...(name.trim() === "" ? {} : { displayName: name.trim() }),
        ...(manual && username.trim() !== "" ? { username: username.trim() } : {}),
        ...(servers === null ? {} : { imap: servers.imap, smtp: servers.smtp }),
      })
      await client.invalidateQueries({ queryKey: keys.accounts })
      host.toast.success(t("connected", { email: account.email }))
      onConnected(account)
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === "confirm_settings") {
        const suggested =
          discovery ??
          (await request<{ result: Discovery | null }>(
            host,
            `/discovery?email=${encodeURIComponent(typed)}`,
          )
            .then(({ result }) => result)
            .catch(() => null))
        if (suggested !== null) {
          setConfirming({ email: typed, found: suggested })
          return
        }
      }
      if (failure instanceof ApiError && failure.code === "settings_required") setManual(true)
      setError(
        connectErrorText(failure, t, { imap: imap.host, smtp: smtp.host }, discovery ?? null),
      )
    } finally {
      setBusy(false)
    }
  }

  const check = useFieldCheck()
  const emailField = check.field(`${id}-email`)
  const passwordField = check.field(`${id}-password`)
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (blocked || !check.check(event.currentTarget)) return
    void connect(
      manual
        ? { imap: { ...imap, host: imap.host.trim() }, smtp: { ...smtp, host: smtp.host.trim() } }
        : null,
    )
  }

  if (confirming !== null)
    return (
      <div className="x:flex x:flex-col x:gap-4">
        <Notice tone="warning" icon={TriangleAlert} title={t("confirmTitle")}>
          {t("confirmBody")}
        </Notice>
        <dl className="x:m-0 x:grid x:grid-cols-[auto_1fr] x:gap-x-4 x:gap-y-1 x:text-sm">
          <dt className="x:text-fg-muted">{t("imapServer")}</dt>
          <dd className="x:m-0 x:font-mono">
            {confirming.settings.imap.host}:{confirming.settings.imap.port}
          </dd>
          <dt className="x:text-fg-muted">{t("smtpServer")}</dt>
          <dd className="x:m-0 x:font-mono">
            {confirming.settings.smtp.host}:{confirming.settings.smtp.port}
          </dd>
        </dl>
        {error !== null && (
          <p role="alert" className="x:m-0 x:text-sm x:text-danger">
            {error}
          </p>
        )}
        <div className="x:flex x:flex-wrap x:gap-2">
          <Button
            disabled={busy}
            onClick={() =>
              void connect({ imap: confirming.settings.imap, smtp: confirming.settings.smtp })
            }
          >
            {busy && <Spinner aria-hidden="true" />}
            {busy ? t("testing") : t("useTheseServers")}
          </Button>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => {
              setImap(confirming.settings.imap)
              setSmtp(confirming.settings.smtp)
              chooseManual()
              setConfirming(null)
            }}
          >
            {t("enterServersMyself")}
          </Button>
        </div>
      </div>
    )

  return (
    <form onSubmit={submit} noValidate className="x:flex x:flex-col x:gap-4" aria-busy={busy}>
      {/* Fields as wide as an address, like the app's settings cards. */}
      <FieldGroup className="x:max-w-sm">
        <Field>
          <FieldLabel htmlFor={`${id}-email`}>{t("emailAddress")}</FieldLabel>
          <Input
            id={`${id}-email`}
            type="email"
            autoComplete="username"
            required
            value={email}
            {...emailField.props}
            onChange={(event) => {
              check.clear(`${id}-email`)
              setEmail(event.target.value)
            }}
          />
          {emailField.error}
        </Field>
        {validEmail && discovery !== undefined && (
          <ProviderHint discovery={discovery} email={email.trim()} />
        )}
        <Field>
          <FieldLabel htmlFor={`${id}-password`}>
            {discovery?.settings.passwords === "app-password" ? t("appPassword") : t("password")}
          </FieldLabel>
          <Input
            id={`${id}-password`}
            type="password"
            autoComplete="current-password"
            required
            disabled={blocked}
            value={password}
            {...passwordField.props}
            onChange={(event) => {
              check.clear(`${id}-password`)
              setPassword(event.target.value)
            }}
          />
          {passwordField.error}
          <FieldDescription>{t("passwordKept")}</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-name`}>{t("yourName")}</FieldLabel>
          <Input
            id={`${id}-name`}
            value={name}
            maxLength={200}
            onChange={(event) => setName(event.target.value)}
          />
          <FieldDescription>{t("yourNameHelp")}</FieldDescription>
        </Field>
      </FieldGroup>
      {manual ? (
        <fieldset className="x:m-0 x:flex x:flex-col x:gap-3 x:rounded-lg x:border x:border-line x:p-3">
          <legend className="x:px-1 x:text-sm x:font-medium">{t("servers")}</legend>
          <Field>
            <FieldLabel htmlFor={`${id}-username`}>{t("username")}</FieldLabel>
            <Input
              id={`${id}-username`}
              value={username}
              placeholder={email}
              autoCapitalize="none"
              onChange={(event) => setUsername(event.target.value)}
            />
            <FieldDescription>{t("usernameHelp")}</FieldDescription>
          </Field>
          <ServerFields imap={imap} smtp={smtp} onImap={setImap} onSmtp={setSmtp} check={check} />
          <p className="x:m-0 x:text-xs x:text-fg-muted">{t("encryptedOnly")}</p>
        </fieldset>
      ) : (
        <Button
          type="button"
          variant="link"
          size="sm"
          className="x:self-start"
          onClick={chooseManual}
        >
          {t("enterServers")}
        </Button>
      )}
      {error !== null && (
        <p role="alert" className="x:m-0 x:flex x:items-start x:gap-1.5 x:text-sm x:text-danger">
          <CircleAlert aria-hidden="true" className="x:mt-0.5 x:size-4 x:shrink-0" />
          {error}
        </p>
      )}
      <div className="x:flex x:flex-wrap x:items-center x:gap-2">
        <Button type="submit" disabled={busy || blocked}>
          {busy && <Spinner aria-hidden="true" />}
          {busy ? t("testing") : t("connect")}
        </Button>
        {onCancel !== undefined && (
          <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>
            {t("cancel")}
          </Button>
        )}
        {busy && <span className="x:text-sm x:text-fg-muted">{t("testingBody")}</span>}
      </div>
    </form>
  )
}

function StateBadge({ account }: { readonly account: Account }) {
  const { t } = useT()
  return account.state === "ok" ? (
    <Badge variant="secondary">{t("stateOk")}</Badge>
  ) : (
    <Badge variant="destructive">{t(`stateShort_${account.state}` satisfies TextKey)}</Badge>
  )
}

function AccountCard({ account }: { readonly account: Account }) {
  const host = useHost()
  const client = useQueryClient()
  const { t, locale } = useT()
  const id = useId()
  const [name, setName] = useState(account.displayName)
  const [signature, setSignature] = useState(account.signature)
  const [images, setImages] = useState(account.remoteImages)
  const [servers, setServers] = useState(false)
  const [username, setUsername] = useState(account.username)
  const [imap, setImap] = useState<Endpoint>({ host: account.imap.host, port: account.imap.port })
  const [smtp, setSmtp] = useState<Endpoint>({ host: account.smtp.host, port: account.smtp.port })
  const [password, setPassword] = useState("")
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [removing, setRemoving] = useState(false)

  const hostChanged =
    imap.host.trim() !== account.imap.host || smtp.host.trim() !== account.smtp.host
  const connectionChanged =
    password !== "" ||
    username.trim() !== account.username ||
    hostChanged ||
    imap.port !== account.imap.port ||
    smtp.port !== account.smtp.port
  const changed =
    connectionChanged ||
    name !== account.displayName ||
    signature !== account.signature ||
    images !== account.remoteImages

  const check = useFieldCheck()
  const passwordField = check.field(`${id}-password`)
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!check.check(event.currentTarget)) return
    setSaving(true)
    setError(null)
    try {
      await send(host, "PATCH", `/accounts/${account.id}`, {
        ...(name !== account.displayName ? { displayName: name } : {}),
        ...(signature !== account.signature ? { signature } : {}),
        ...(images !== account.remoteImages ? { remoteImages: images } : {}),
        ...(username.trim() !== account.username ? { username: username.trim() } : {}),
        ...(imap.host.trim() !== account.imap.host || imap.port !== account.imap.port
          ? { imap: { host: imap.host.trim(), port: imap.port } }
          : {}),
        ...(smtp.host.trim() !== account.smtp.host || smtp.port !== account.smtp.port
          ? { smtp: { host: smtp.host.trim(), port: smtp.port } }
          : {}),
        ...(password === "" ? {} : { password }),
      })
      setPassword("")
      await client.invalidateQueries({ queryKey: keys.accounts })
      host.toast.success(t("accountSaved"))
    } catch (failure) {
      setError(connectErrorText(failure, t, { imap: imap.host, smtp: smtp.host }, null))
    } finally {
      setSaving(false)
    }
  }

  const remove = async () => {
    try {
      await send(host, "DELETE", `/accounts/${account.id}`)
      setRemoving(false)
      await client.invalidateQueries({ queryKey: keys.all })
      host.toast.success(t("accountRemoved", { email: account.email }))
    } catch (failure) {
      host.toast.error(errorText(failure, t))
    }
  }

  const sync = () =>
    void send(host, "POST", `/accounts/${account.id}/sync`).then(
      () => host.toast.success(t("syncStarted")),
      () => host.toast.error(t("syncFailed")),
    )

  const status: ReactNode =
    account.state === "ok" ? (
      account.lastSyncAt === null ? (
        t("firstSync")
      ) : (
        t("syncedAgo", { when: relativeTime(account.lastSyncAt, locale) })
      )
    ) : (
      <Notice
        tone="danger"
        announce="alert"
        icon={CircleAlert}
        title={t(`state_${account.state}` satisfies TextKey)}
      >
        <p className="x:m-0">{t(`stateHelp_${account.state}` satisfies TextKey)}</p>
        {account.lastError !== null && (
          <p className="x:m-0 x:mt-1 x:text-xs x:text-fg-muted">
            {t("serverSaid", { message: account.lastError })}
          </p>
        )}
      </Notice>
    )

  return (
    <SettingsCard
      title={account.email}
      description={
        <span className="x:flex x:flex-col x:gap-2">
          <StateBadge account={account} />
          <span className="x:text-sm x:text-fg-muted">
            {account.state === "ok" ? status : null}
          </span>
        </span>
      }
      footer={
        <Button type="submit" form={`${id}-form`} disabled={!changed || saving}>
          {saving && <Spinner aria-hidden="true" />}
          {saving && connectionChanged ? t("testing") : t("save")}
        </Button>
      }
      footerNote={
        <span className="x:flex x:flex-wrap x:gap-2">
          <Button variant="outline" size="sm" onClick={sync}>
            <RefreshCw aria-hidden="true" />
            {t("syncNow")}
          </Button>
          <Button variant="destructive" size="sm" onClick={() => setRemoving(true)}>
            {t("removeAccount")}
          </Button>
        </span>
      }
    >
      <form
        id={`${id}-form`}
        onSubmit={(event) => void save(event)}
        noValidate
        className="x:flex x:flex-col x:gap-4"
      >
        {account.state !== "ok" && status}
        {account.deletesPermanently === false && (
          <Notice icon={Trash2} title={t("marksDeletedOnlyTitle")}>
            {t("marksDeletedOnly")}
          </Notice>
        )}
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor={`${id}-name`}>{t("yourName")}</FieldLabel>
            <Input
              id={`${id}-name`}
              value={name}
              maxLength={200}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${id}-signature`}>{t("signature")}</FieldLabel>
            <Textarea
              id={`${id}-signature`}
              value={signature}
              maxLength={2000}
              rows={3}
              onChange={(event) => setSignature(event.target.value)}
            />
            <FieldDescription>{t("signatureHelp")}</FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor={`${id}-images`}>{t("remoteImagesSetting")}</FieldLabel>
            <Select
              id={`${id}-images`}
              options={[
                { value: "ask", label: t("imagesAsk") },
                { value: "always", label: t("imagesAlwaysAll") },
              ]}
              value={images}
              onValueChange={(value) => setImages(value === "always" ? "always" : "ask")}
              className="x:w-full x:sm:w-80"
            />
            <FieldDescription>{t("remoteImagesHelp")}</FieldDescription>
          </Field>
        </FieldGroup>
        {servers ? (
          <fieldset className="x:m-0 x:flex x:flex-col x:gap-3 x:rounded-lg x:border x:border-line x:p-3">
            <legend className="x:px-1 x:text-sm x:font-medium">{t("servers")}</legend>
            <Field>
              <FieldLabel htmlFor={`${id}-username`}>{t("username")}</FieldLabel>
              <Input
                id={`${id}-username`}
                value={username}
                autoCapitalize="none"
                onChange={(event) => setUsername(event.target.value)}
              />
            </Field>
            <ServerFields imap={imap} smtp={smtp} onImap={setImap} onSmtp={setSmtp} check={check} />
            <Field>
              <FieldLabel htmlFor={`${id}-password`}>{t("newPassword")}</FieldLabel>
              <Input
                id={`${id}-password`}
                type="password"
                autoComplete="new-password"
                value={password}
                required={hostChanged}
                {...passwordField.props}
                onChange={(event) => {
                  check.clear(`${id}-password`)
                  setPassword(event.target.value)
                }}
              />
              {passwordField.error}
              <FieldDescription>
                {hostChanged ? t("passwordRequired") : t("newPasswordHelp")}
              </FieldDescription>
            </Field>
          </fieldset>
        ) : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="x:self-start"
            onClick={() => setServers(true)}
          >
            <ServerCog aria-hidden="true" />
            {t("changeServers")}
          </Button>
        )}
        {error !== null && (
          <p role="alert" className="x:m-0 x:flex x:items-start x:gap-1.5 x:text-sm x:text-danger">
            <CircleAlert aria-hidden="true" className="x:mt-0.5 x:size-4 x:shrink-0" />
            {error}
          </p>
        )}
      </form>
      <AlertDialog open={removing} onOpenChange={setRemoving}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("removeTitle", { email: account.email })}</AlertDialogTitle>
            <AlertDialogDescription>{t("removeBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
            <Button variant="destructive-solid" onClick={() => void remove()}>
              {t("removeAccount")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsCard>
  )
}

export function AccountsPage() {
  const host = useHost()
  const { t } = useT()
  useMailRealtime()
  const accounts = useAccounts(host)
  const [adding, setAdding] = useState(false)
  const list = accounts.data?.accounts ?? []
  const first = accounts.data !== undefined && list.length === 0
  return (
    // The page header keeps its own bottom margin, as on the app's settings pages; the gap is
    // only between the cards.
    <div className="x:flex x:w-full x:flex-col">
      <PageHeader
        title={t("accountsTitle")}
        description={t("accountsDescription")}
        actions={
          list.length > 0 ? (
            <>
              <PageLink path="/">
                <ArrowLeft aria-hidden="true" />
                {t("backToMail")}
              </PageLink>
              {!adding && (
                <Button onClick={() => setAdding(true)}>
                  <MailPlus aria-hidden="true" />
                  {t("addAccount")}
                </Button>
              )}
            </>
          ) : undefined
        }
      />
      <div className="x:flex x:flex-col x:gap-6">
        {accounts.isPending ? (
          <LoadingRows rows={4} />
        ) : accounts.isError ? (
          <Notice
            tone="danger"
            announce="alert"
            icon={CircleAlert}
            title={t("mailFailed")}
            actions={
              <Button size="sm" variant="outline" onClick={() => void accounts.refetch()}>
                {t("retry")}
              </Button>
            }
          >
            {errorText(accounts.error, t)}
          </Notice>
        ) : (
          <>
            {(first || adding) && (
              // The first visit says what Mail does in the form's own card, not in a second block.
              <SettingsCard
                title={first ? t("welcomeTitle") : t("connectTitle")}
                description={first ? t("welcomeBody") : t("connectDescription")}
              >
                <ConnectForm
                  onConnected={() => {
                    setAdding(false)
                    if (first) host.navigate("/")
                  }}
                  {...(first ? {} : { onCancel: () => setAdding(false) })}
                />
              </SettingsCard>
            )}
            {list.map((account) => (
              <AccountCard key={account.id} account={account} />
            ))}
            <p className="x:m-0 x:text-sm x:text-fg-muted">{t("privacyNote")}</p>
          </>
        )}
      </div>
    </div>
  )
}
