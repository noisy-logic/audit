/**
 * A person's own GitHub account, on their settings and on `/x/github/connect` where GitHub's
 * sign-in comes back: what it is for, whether it is connected and used, connecting and
 * disconnecting. A flow that came back with `?connected=` or `?error=` says how it went once.
 */
import { solid } from "@audit/component-sdk/web/solid"
import { Banner } from "@audit/kit/banner"
import { Badge } from "@audit/kit/badge"
import { Button } from "@audit/kit/button"
import { SettingsRow, SettingsSection } from "@audit/kit/settings"
import { createSignal, For, onMount, Show } from "solid-js"
import {
  createQuery,
  dateText,
  flowError,
  GitHubScope,
  keys,
  type MeView,
  messageOf,
  useGitHub,
} from "./app.tsx"

export const Account = () => {
  const { context, t } = useGitHub()
  const me = createQuery(context, () => ({
    queryKey: keys.me,
    queryFn: () => context.api.json<MeView>("GET", "/me"),
  }))
  const [notice, setNotice] = createSignal<string | null>(null)
  const [busy, setBusy] = createSignal<string | null>(null)
  onMount(() => {
    const search = new URLSearchParams(location.search)
    const error = search.get("error")
    if (error !== null) setNotice(flowError(error, t))
    else if (search.has("connected")) context.toast({ title: t("connected"), tone: "success" })
  })
  const accountOf = (app: string) => me().data?.accounts.find((account) => account.app === app)
  const connect = async (app: string) => {
    setBusy(app)
    try {
      const { url } = await context.api.json<{ url: string }>("POST", "/connect", { app })
      location.assign(url)
    } catch (failure) {
      setNotice(messageOf(failure, t))
      setBusy(null)
    }
  }
  const disconnect = async (app: string) => {
    const sure = await context.confirm({
      title: t("disconnectTitle"),
      description: t("disconnectText"),
      confirmLabel: t("disconnect"),
      danger: true,
    })
    if (!sure) return
    setBusy(app)
    try {
      await context.api.json("DELETE", `/accounts/${app}`)
      await context.queryClient.invalidateQueries({ queryKey: keys.me })
      context.toast({ title: t("disconnected") })
    } catch (failure) {
      context.toast({ title: messageOf(failure, t), tone: "error" })
    } finally {
      setBusy(null)
    }
  }
  // Apps the person sees, plus hosts of accounts they still have where they may no longer connect.
  const rows = () => {
    const data = me().data
    if (data === undefined) return []
    const apps = data.apps.map((app) => ({ app: app.id, host: app.host }))
    const kept = data.accounts
      .filter((account) => !apps.some((app) => app.app === account.app))
      .map((account) => ({ app: account.app, host: account.host ?? "" }))
    return [...apps, ...kept]
  }
  return (
    <div class="gh-page">
      <Show when={notice()}>{(text) => <Banner tone="danger">{text()}</Banner>}</Show>
      <SettingsSection title={t("accountTitle")} description={t("accountWhat")}>
        <Show when={me().data}>
          {(data) => (
            <Show
              when={rows().length > 0}
              fallback={
                <Show
                  when={data().mayConnect}
                  fallback={<p class="gh-help gh-pad">{t("mayNotConnect")}</p>}
                >
                  {/* Who can set it up gets the way there instead of being told to ask. */}
                  <Show
                    when={context.user?.role === "owner" || context.user?.role === "admin"}
                    fallback={<p class="gh-help gh-pad">{t("noApps")}</p>}
                  >
                    <p class="gh-help gh-pad">
                      {t("noAppsYet")}{" "}
                      <a
                        class="gh-link"
                        href="/admin/x/github"
                        onClick={(event) => {
                          if (event.button !== 0 || event.metaKey || event.ctrlKey) return
                          event.preventDefault()
                          context.open("/admin/x/github")
                        }}
                      >
                        {t("setUpGitHub")}
                      </a>
                    </p>
                  </Show>
                </Show>
              }
            >
              <For each={rows()}>
                {(row) => {
                  const account = () => accountOf(row.app)
                  return (
                    <SettingsRow
                      label={row.host}
                      description={
                        <Show
                          when={account()}
                          fallback={data().mayConnect ? undefined : t("mayNotConnect")}
                        >
                          {(linked) => (
                            <>
                              <span>{t("connectedAs", { login: linked().login })}. </span>
                              <span>
                                {data().mayConnect
                                  ? t("connectedSince", {
                                      date: dateText(context, linked().connectedAt),
                                    })
                                  : t("notUsedText")}
                              </span>
                            </>
                          )}
                        </Show>
                      }
                    >
                      <div class="gh-row-actions">
                        <Show
                          when={account()}
                          fallback={
                            <Show when={data().mayConnect}>
                              <Button
                                variant="primary"
                                loading={busy() === row.app}
                                onClick={() => void connect(row.app)}
                              >
                                {t("connect")}
                              </Button>
                            </Show>
                          }
                        >
                          <Badge tone={data().mayConnect ? "success" : "warning"} dot>
                            {data().mayConnect ? t("inUse") : t("notUsed")}
                          </Badge>
                          <Button
                            variant="secondary-destructive"
                            loading={busy() === row.app}
                            onClick={() => void disconnect(row.app)}
                          >
                            {t("disconnect")}
                          </Button>
                        </Show>
                      </div>
                    </SettingsRow>
                  )
                }}
              </For>
            </Show>
          )}
        </Show>
      </SettingsSection>
    </div>
  )
}

const Panel = () => (
  <GitHubScope>
    <Account />
  </GitHubScope>
)

export default solid(Panel)
