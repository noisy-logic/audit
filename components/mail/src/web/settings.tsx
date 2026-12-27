/**
 * The person's settings panel, Settings → Mail: how the list reads, and where the accounts are.
 * It loads none of the reader, the composer or the account forms.
 */
import type { SettingsPanelProps } from "@audit/component-sdk/web"
import { solid } from "@audit/component-sdk/web/solid"
import { Button } from "@audit/kit/button"
import { Select } from "@audit/kit/select"
import { SettingsRow, SettingsSection } from "@audit/kit/settings"
import { MailPlus } from "lucide-solid"
import { createSignal, For, onCleanup } from "solid-js"
import { MailScope, useMail } from "./app.tsx"
import type { TextKey } from "./i18n.ts"
import { DEFAULT_PREFERENCES, preferences } from "./live.ts"

const SettingsPanel = () => {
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

const Settings = (_props: SettingsPanelProps) => (
  <MailScope>
    <SettingsPanel />
  </MailScope>
)

export default solid(Settings)
