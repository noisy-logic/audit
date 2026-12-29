/**
 * Setting GitHub up, for people with its `manage` permission: registering a GitHub App through
 * GitHub's manifest flow (on github.com or an Enterprise host the workspace allows), installing it,
 * confirming and removing installations, how events arrive and the latest deliveries, and a plain
 * warning when a person rather than an organization owns an app. Flows that come back here say
 * how they went once (`?registered=`, `?installed=`, `?error=`).
 */
import { solid } from "@audit/component-sdk/web/solid"
import { Badge } from "@audit/kit/badge"
import { Banner } from "@audit/kit/banner"
import { Button } from "@audit/kit/button"
import { Switch as Toggle } from "@audit/kit/choice"
import { Field, Input } from "@audit/kit/field"
import { Select } from "@audit/kit/select"
import { SettingsRow, SettingsSection } from "@audit/kit/settings"
import { createSignal, For, onMount, Show } from "solid-js"
import {
  type AdminView,
  agoText,
  createQuery,
  type Delivery,
  flowError,
  GitHubScope,
  keys,
  messageOf,
  useGitHub,
  webOf,
} from "./app.tsx"
import type { TextKey } from "./i18n.ts"

type App = AdminView["apps"][number]

const Register = (props: { readonly hosts: ReadonlyArray<string> }) => {
  const { context, t } = useGitHub()
  const [host, setHost] = createSignal<string | undefined>()
  const [owner, setOwner] = createSignal("")
  const [isPublic, setPublic] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string | null>(null)
  const chosen = () => host() ?? props.hosts[0] ?? "github.com"
  const submit = async (event: SubmitEvent) => {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const { url } = await context.api.json<{ url: string }>("POST", "/apps", {
        host: chosen(),
        owner: owner().trim(),
        public: isPublic(),
      })
      location.assign(url)
    } catch (failure) {
      setError(messageOf(failure, t))
      setBusy(false)
    }
  }
  return (
    <SettingsSection title={t("registerTitle")} description={t("registerText")}>
      <form class="gh-form gh-pad" onSubmit={(event) => void submit(event)}>
        {/* For someone who has never made a GitHub App: what it is and what comes next. */}
        <div class="gh-steps-intro">
          <p>{t("setupWhat")}</p>
          <ol class="gh-steps">
            <li>{t("setupStep1")}</li>
            <li>{t("setupStep2")}</li>
            <li>{t("setupStep3")}</li>
          </ol>
        </div>
        <Show when={props.hosts.length > 1}>
          <Select
            label={t("host")}
            value={chosen()}
            options={props.hosts.map((name) => ({ value: name, label: name }))}
            onChange={setHost}
          />
        </Show>
        <Field label={t("organization")} help={t("organizationHelp")}>
          <Input
            value={owner()}
            placeholder={t("organizationPlaceholder")}
            autocomplete="off"
            spellcheck={false}
            onInput={(event) => setOwner(event.currentTarget.value)}
          />
        </Field>
        <Show when={owner().trim() === ""}>
          <Banner tone="warning">{t("personalWarningBefore")}</Banner>
        </Show>
        <Toggle label={t("publicApp")} checked={isPublic()} onChange={setPublic} />
        <p class="gh-help">{t("publicHelp")}</p>
        <Show when={error()}>
          {(message) => (
            <p class="gh-error" role="alert">
              {message()}
            </p>
          )}
        </Show>
        <div class="gh-form-actions">
          <Button type="submit" variant="primary" loading={busy()}>
            {t("register")}
          </Button>
        </div>
      </form>
    </SettingsSection>
  )
}

const Deliveries = (props: { readonly app: string }) => {
  const { context, t } = useGitHub()
  const list = createQuery(context, () => ({
    queryKey: keys.deliveries(props.app),
    queryFn: () =>
      context.api.json<ReadonlyArray<Delivery>>("GET", `/apps/${props.app}/deliveries`),
  }))
  const stateText = (delivery: Delivery) =>
    t(`state_${delivery.state}` as TextKey, { count: delivery.attempts })
  return (
    <Show when={list().data}>
      {(rows) => (
        <Show when={rows().length > 0} fallback={<p class="gh-help gh-pad">{t("noDeliveries")}</p>}>
          <ul class="gh-deliveries">
            <For each={rows()}>
              {(delivery) => (
                <li class="gh-delivery" data-state={delivery.state}>
                  <span class="gh-delivery-event">{delivery.event}</span>
                  <span class="gh-help">
                    {agoText(context, delivery.receivedAt)} ·{" "}
                    {t(`source_${delivery.source}` as TextKey)}
                  </span>
                  <Badge
                    tone={
                      delivery.state === "handled"
                        ? "success"
                        : delivery.state === "failing"
                          ? "danger"
                          : "neutral"
                    }
                  >
                    {stateText(delivery)}
                  </Badge>
                  <Show when={delivery.error}>
                    {(error) => <span class="gh-delivery-error">{error()}</span>}
                  </Show>
                </li>
              )}
            </For>
          </ul>
        </Show>
      )}
    </Show>
  )
}

const AppSection = (props: { readonly app: App }) => {
  const { context, t } = useGitHub()
  const [showDeliveries, setShowDeliveries] = createSignal(false)
  const [busy, setBusy] = createSignal<string | null>(null)
  const refresh = () => context.queryClient.invalidateQueries({ queryKey: keys.admin })
  const run = async (id: string, request: () => Promise<unknown>, done: string) => {
    setBusy(id)
    try {
      await request()
      await refresh()
      context.toast({ title: done, tone: "success" })
    } catch (failure) {
      context.toast({ title: messageOf(failure, t), tone: "error" })
    } finally {
      setBusy(null)
    }
  }
  const install = async () => {
    setBusy("install")
    try {
      const { url } = await context.api.json<{ url: string }>(
        "POST",
        `/apps/${props.app.id}/install`,
      )
      location.assign(url)
    } catch (failure) {
      context.toast({ title: messageOf(failure, t), tone: "error" })
      setBusy(null)
    }
  }
  const removeInstallation = async (installation: App["installations"][number]) => {
    const sure = await context.confirm({
      title: t("removeInstallationTitle", { account: installation.account }),
      description: t("removeInstallationText"),
      confirmLabel: t("remove"),
      danger: true,
    })
    if (sure)
      await run(
        `remove-${installation.id}`,
        () => context.api.json("DELETE", `/apps/${props.app.id}/installations/${installation.id}`),
        t("removed"),
      )
  }
  const removeApp = async () => {
    const sure = await context.confirm({
      title: t("removeAppTitle", { slug: props.app.slug }),
      description: t("removeAppText"),
      confirmLabel: t("removeApp"),
      danger: true,
    })
    if (sure)
      await run("app", () => context.api.json("DELETE", `/apps/${props.app.id}`), t("removed"))
  }
  const personal = () => props.app.ownerType !== "Organization"
  return (
    <SettingsSection
      title={t("appTitle", { slug: props.app.slug, host: props.app.host })}
      action={
        <Button
          variant="secondary-destructive"
          size="sm"
          loading={busy() === "app"}
          onClick={() => void removeApp()}
        >
          {t("removeApp")}
        </Button>
      }
    >
      <Show when={personal()}>
        <div class="gh-pad">
          {/* The link under the text, not beside it: on a phone the text keeps the width. */}
          <Banner tone="warning" title={t("personalWarningTitle")}>
            <p class="gh-banner-text">{t("personalWarning", { owner: props.app.owner })}</p>
            <a
              class="gh-link"
              href={`${webOf(props.app.host)}/settings/apps/${props.app.slug}/advanced`}
              target="_blank"
              rel="noopener noreferrer"
            >
              {t("transfer")}
            </a>
          </Banner>
        </div>
      </Show>
      <SettingsRow label={t("owner")}>
        <span class="gh-value">
          {personal()
            ? t("ownerPerson", { owner: props.app.owner })
            : t("ownerOrganization", { owner: props.app.owner })}
        </span>
      </SettingsRow>
      <SettingsRow
        label={t("events")}
        description={
          <Show when={props.app.events.lastError !== null && props.app.events.lastErrorAt}>
            {(at) =>
              t("lastError", {
                when: agoText(context, at()),
                error: props.app.events.lastError ?? "",
              })
            }
          </Show>
        }
      >
        <Badge tone={props.app.events.healthy ? "success" : "warning"} dot>
          {t(`mode_${props.app.events.mode}` as TextKey)}
        </Badge>
      </SettingsRow>
      <SettingsRow label={t("installations")} stacked>
        {/* The row's own action first, apart from the installations' Remove buttons below it. */}
        <div class="gh-form-actions gh-start">
          <Button size="sm" loading={busy() === "install"} onClick={() => void install()}>
            {t("install")}
          </Button>
        </div>
        <Show
          when={props.app.installations.length > 0}
          fallback={<p class="gh-help">{t("noInstallations")}</p>}
        >
          <ul class="gh-list">
            <For each={props.app.installations}>
              {(installation) => (
                <li class="gh-row">
                  <span class="gh-row-card">
                    <span class="gh-value">{installation.account}</span>
                    <span class="gh-help">
                      {" "}
                      ·{" "}
                      {installation.accountType === "Organization"
                        ? t("organizationKind")
                        : t("personKind")}
                    </span>
                  </span>
                  <Badge
                    tone={
                      installation.suspended
                        ? "danger"
                        : installation.confirmed
                          ? "success"
                          : "warning"
                    }
                  >
                    {installation.suspended
                      ? t("suspended")
                      : installation.confirmed
                        ? t("confirmed")
                        : t("pending")}
                  </Badge>
                  <Show when={!installation.confirmed && !installation.suspended}>
                    <Button
                      size="sm"
                      loading={busy() === `confirm-${installation.id}`}
                      onClick={() =>
                        void run(
                          `confirm-${installation.id}`,
                          () =>
                            context.api.json(
                              "POST",
                              `/apps/${props.app.id}/installations/${installation.id}/confirm`,
                            ),
                          t("installed"),
                        )
                      }
                    >
                      {t("confirm")}
                    </Button>
                  </Show>
                  <Button
                    size="sm"
                    variant="secondary-destructive"
                    aria-label={t("removeInstallation", { account: installation.account })}
                    loading={busy() === `remove-${installation.id}`}
                    onClick={() => void removeInstallation(installation)}
                  >
                    {t("remove")}
                  </Button>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </SettingsRow>
      <SettingsRow label={t("deliveries")} stacked>
        <div class="gh-form-actions gh-start">
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={showDeliveries()}
            onClick={() => setShowDeliveries((open) => !open)}
          >
            {showDeliveries() ? t("hideDeliveries") : t("showDeliveries")}
          </Button>
        </div>
        <Show when={showDeliveries()}>
          <Deliveries app={props.app.id} />
        </Show>
      </SettingsRow>
    </SettingsSection>
  )
}

export const Setup = (props: { readonly admin: AdminView }) => {
  const { context, t } = useGitHub()
  const [registering, setRegistering] = createSignal(false)
  const [notice, setNotice] = createSignal<{ tone: "success" | "danger"; text: string } | null>(
    null,
  )
  onMount(() => {
    const search = new URLSearchParams(location.search)
    const error = search.get("error")
    if (error !== null) setNotice({ tone: "danger", text: flowError(error, t) })
    else if (search.has("registered")) setNotice({ tone: "success", text: t("registered") })
    else if (search.has("installed")) setNotice({ tone: "success", text: t("installed") })
    else if (search.has("connected")) context.toast({ title: t("connected"), tone: "success" })
  })
  return (
    <div class="gh-page">
      <Show when={notice()}>{(shown) => <Banner tone={shown().tone}>{shown().text}</Banner>}</Show>
      <Banner tone="info" title={t("readOnlyTitle")}>
        {t("readOnlyText")}
      </Banner>
      <For each={props.admin.apps}>{(app) => <AppSection app={app} />}</For>
      {/* With an app set up, registering one more is rare: it waits behind a button. */}
      <Show
        when={props.admin.apps.length === 0 || registering()}
        fallback={
          <div class="gh-form-actions gh-start">
            <Button size="sm" variant="secondary" onClick={() => setRegistering(true)}>
              {t("registerAnother")}
            </Button>
          </div>
        }
      >
        <Register hosts={props.admin.hosts} />
      </Show>
      <p class="gh-help">{t("enterpriseHint")}</p>
    </div>
  )
}

/** The set-up where it is wanted: the GitHub page for those who manage it, and the admin settings. */
export const SetupLoaded = () => {
  const { context } = useGitHub()
  const admin = createQuery(context, () => ({
    queryKey: keys.admin,
    queryFn: () => context.api.json<AdminView>("GET", "/admin"),
    retry: false,
  }))
  return <Show when={admin().data}>{(view) => <Setup admin={view()} />}</Show>
}

const Panel = () => (
  <GitHubScope>
    <SetupLoaded />
  </GitHubScope>
)

export default solid(Panel)
