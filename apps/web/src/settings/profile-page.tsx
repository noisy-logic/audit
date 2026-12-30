import type { Locale } from "@audit/domain/identity/schema"
import { Button } from "@audit/kit/button"
import { SegmentedControl, Switch } from "@audit/kit/choice"
import { Input } from "@audit/kit/field"
import { Combobox, Select } from "@audit/kit/select"
import { SettingsRow, SettingsSection } from "@audit/kit/settings"
import { callApi } from "@audit/web-core/api"
import { keys, sessionQuery } from "@audit/web-core/queries"
import { singleKeyShortcuts } from "@audit/web-core/shortcuts/keys"
import type { ThemeMode } from "@audit/web-core/theme"
import { t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import Monitor from "lucide-solid/icons/monitor"
import Moon from "lucide-solid/icons/moon"
import Sun from "lucide-solid/icons/sun"
import { createSignal, createUniqueId, Show } from "solid-js"
import { chooseTheme, themeChoice } from "../shell/theme.ts"
import { useSingleKeys } from "../lib/reactive.ts"
import { applyChange, SettingsScreen, usePending } from "./frame.tsx"

const LANGUAGES: ReadonlyArray<{ value: Locale; label: string; lang?: string }> = [
  { value: "en", label: "English", lang: "en" },
  { value: "es", label: "Español", lang: "es" },
  { value: "pt-BR", label: "Português (Brasil)", lang: "pt-BR" },
]

const timeZones = (): ReadonlyArray<string> => {
  try {
    return Intl.supportedValuesOf("timeZone")
  } catch {
    return ["UTC"]
  }
}

/** Profile: how the person appears, how the app looks on this device, and their language. */
export const ProfilePage = () => {
  const queryClient = useQueryClient()
  const session = useQuery(() => sessionQuery)
  const me = () => session.data ?? undefined
  const nameId = createUniqueId()
  const titleId = createUniqueId()
  const [name, setName] = createSignal<string | undefined>()
  const [title, setTitle] = createSignal<string | undefined>()
  const [pending, run] = usePending()
  const singleKeys = useSingleKeys()

  const currentName = () => name() ?? me()?.displayName ?? ""
  const currentTitle = () => title() ?? me()?.title ?? ""
  const dirty = () =>
    (name() !== undefined && name() !== me()?.displayName) ||
    (title() !== undefined && title() !== (me()?.title ?? ""))

  const refresh = () => queryClient.invalidateQueries({ queryKey: keys.session })
  const update = (payload: Parameters<typeof updateProfile>[0], success: string) =>
    applyChange(() => updateProfile(payload).then(refresh), success)

  const saveProfile = async (event: SubmitEvent) => {
    event.preventDefault()
    const ok = await run(() =>
      update(
        { displayName: currentName().trim(), title: currentTitle().trim() || null },
        t`Profile saved`,
      ),
    )
    if (ok) {
      setName(undefined)
      setTitle(undefined)
    }
  }

  return (
    <SettingsScreen title={t`Profile`} description={t`How you appear in the workspace.`}>
      <Show when={me()}>
        {(person) => (
          <>
            <form onSubmit={(event) => void saveProfile(event)}>
              <SettingsSection
                title={t`Account`}
                description={t`Your name and title, as others see them on tasks and in chat.`}
                footer={
                  <Button type="submit" variant="primary" disabled={!dirty()} loading={pending()}>
                    {t`Save profile`}
                  </Button>
                }
              >
                <SettingsRow label={t`Display name`} for={nameId}>
                  <Input
                    id={nameId}
                    class="sm:w-72"
                    value={currentName()}
                    required
                    maxLength={120}
                    autocomplete="name"
                    onInput={(event) => setName(event.currentTarget.value)}
                  />
                </SettingsRow>
                <SettingsRow
                  label={t`Title`}
                  description={t`Your role, such as Designer. Optional.`}
                  for={titleId}
                >
                  <Input
                    id={titleId}
                    class="sm:w-72"
                    value={currentTitle()}
                    maxLength={120}
                    autocomplete="organization-title"
                    onInput={(event) => setTitle(event.currentTarget.value)}
                  />
                </SettingsRow>
                <SettingsRow
                  label={t`Email`}
                  description={t`Ask an admin to change the address you sign in with.`}
                >
                  <span class="text-base text-fg break-all">{person().email}</span>
                </SettingsRow>
              </SettingsSection>
            </form>

            <SettingsSection title={t`Appearance`} description={t`Stored on this device only.`}>
              <SettingsRow label={t`Theme`}>
                <SegmentedControl
                  label={t`Theme`}
                  value={themeChoice() ?? "system"}
                  onChange={(value) => chooseTheme(value as ThemeMode)}
                  options={[
                    { value: "light", label: t`Light`, icon: Sun },
                    { value: "dark", label: t`Dark`, icon: Moon },
                    { value: "system", label: t`System`, icon: Monitor },
                  ]}
                />
              </SettingsRow>
            </SettingsSection>

            <SettingsSection title={t`Keyboard`} description={t`Stored on this device only.`}>
              <SettingsRow
                label={t`Single-key shortcuts`}
                description={t`Keys such as / to search, G then I for the inbox and N for a new task. Turn them off if you use speech input or press keys by accident.`}
              >
                <Switch
                  label={t`Single-key shortcuts`}
                  hideLabel
                  checked={singleKeys()}
                  onChange={(on) => singleKeyShortcuts.set(on)}
                />
              </SettingsRow>
            </SettingsSection>

            <SettingsSection
              title={t`Language and region`}
              description={t`The language of the interface and the time zone of dates and reminders.`}
            >
              <SettingsRow label={t`Language`}>
                <Select
                  label={t`Language`}
                  hideLabel
                  class="sm:w-60"
                  value={person().locale ?? "default"}
                  options={[{ value: "default", label: t`Workspace default` }, ...LANGUAGES]}
                  onChange={(value) =>
                    void update(
                      { locale: value === "default" ? null : (value as Locale) },
                      t`Language changed`,
                    )
                  }
                />
              </SettingsRow>
              <SettingsRow label={t`Time zone`}>
                <Combobox
                  label={t`Time zone`}
                  hideLabel
                  class="sm:w-72"
                  value={person().timezone}
                  // The person's zone may be an older name the list leaves out (`Asia/Calcutta`).
                  options={[...new Set([person().timezone, ...timeZones()])].map((zone) => ({
                    value: zone,
                    label: zone,
                  }))}
                  onChange={(value) => {
                    if (value !== undefined && value !== person().timezone)
                      void update({ timezone: value }, t`Time zone changed`)
                  }}
                />
              </SettingsRow>
            </SettingsSection>
          </>
        )}
      </Show>
    </SettingsScreen>
  )
}

const updateProfile = (payload: {
  displayName?: string
  title?: string | null
  timezone?: string
  locale?: Locale | null
}) => callApi((api) => api.me.updateProfile({ payload }))
