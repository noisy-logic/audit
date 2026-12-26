import { t as tMacro } from "@lingui/core/macro"
import { Trans, useLingui } from "@lingui/react/macro"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { createFileRoute } from "@tanstack/react-router"
import { useMemo, type FormEvent } from "react"
import type { Locale } from "@audit/domain/identity/schema"
import { Label } from "@audit/ui/label.tsx"
import { SegmentedControl, SegmentedControlItem } from "@audit/ui/segmented-control.tsx"
import { Select } from "@audit/ui/select.tsx"
import { useTheme, type Density, type ThemeMode } from "@audit/ui/theme.tsx"
import { Monitor, Moon, Rows3, Rows4, Sun } from "lucide-react"
import { ErrorMessage, PageHeader, SettingsCard } from "../components/feedback.tsx"
import { fieldWidth, TextField } from "../components/form.tsx"
import { SaveActions, SaveStatus, useDraft } from "../components/settings/parts.tsx"
import { useMe } from "../components/use-me.ts"
import { callApi } from "@audit/web-core/api"
import { keys } from "@audit/web-core/queries"
import { FIELD_LIMITS } from "@audit/web-core/forms"

export const Route = createFileRoute("/_app/settings/profile")({
  staticData: { crumb: () => ({ label: tMacro`Profile` }) },
  component: ProfilePage,
})

const WORKSPACE_LOCALE = "workspace"
type LocaleChoice = Locale | typeof WORKSPACE_LOCALE

const LOCALE_NAMES: Record<Locale, string> = {
  en: "English",
  "pt-BR": "Português (Brasil)",
  es: "Español",
}

function ProfilePage() {
  const { t } = useLingui()
  return (
    <>
      <PageHeader title={t`Profile`} description={t`How you appear in the workspace.`} />
      <div className="space-y-6">
        <AccountCard />
        <AppearanceCard />
      </div>
    </>
  )
}

interface Profile {
  readonly displayName: string
  readonly title: string
  readonly timezone: string
  readonly locale: LocaleChoice
}

function AccountCard() {
  const { t } = useLingui()
  const me = useMe()
  const queryClient = useQueryClient()
  const draft = useDraft<Profile>({
    displayName: me.displayName,
    title: me.title ?? "",
    timezone: me.timezone,
    locale: me.locale ?? WORKSPACE_LOCALE,
  })
  const timezones = useMemo(() => {
    const zones = Intl.supportedValuesOf("timeZone")
    return zones.includes(me.timezone) ? zones : [me.timezone, ...zones]
  }, [me.timezone])

  const save = useMutation({
    mutationFn: (input: Profile) => {
      const title = input.title.trim()
      return callApi((api) =>
        api.me.updateProfile({
          payload: {
            displayName: input.displayName.trim(),
            title: title === "" ? null : title,
            timezone: input.timezone,
            locale: input.locale === WORKSPACE_LOCALE ? null : input.locale,
          },
        }),
      )
    },
    onSuccess: async (_, sent) => {
      draft.saved({ ...sent, displayName: sent.displayName.trim(), title: sent.title.trim() })
      await queryClient.invalidateQueries({ queryKey: keys.session })
    },
  })

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    save.mutate(draft.value)
  }

  return (
    <SettingsCard
      title={t`Account`}
      description={
        <Trans>
          Signed in as <span className="font-medium text-fg">{me.email}</span>. Your name and title
          show next to your work and in mentions.
        </Trans>
      }
      onSubmit={onSubmit}
      footerNote={<SaveStatus dirty={draft.dirty} saved={save.isSuccess} failed={save.isError} />}
      footer={<SaveActions dirty={draft.dirty} pending={save.isPending} onDiscard={draft.reset} />}
    >
      <TextField
        name="displayName"
        width="md"
        label={t`Display name`}
        autoComplete="name"
        value={draft.value.displayName}
        onChange={(event) => draft.set({ displayName: event.currentTarget.value })}
        required
        maxLength={FIELD_LIMITS.personName}
      />
      <TextField
        name="title"
        width="md"
        label={t`Title`}
        autoComplete="organization-title"
        hint={t`Optional, e.g. Product designer.`}
        value={draft.value.title}
        onChange={(event) => draft.set({ title: event.currentTarget.value })}
        maxLength={FIELD_LIMITS.personTitle}
      />
      <div className="space-y-2">
        <Label htmlFor="timezone">
          <Trans>Time zone</Trans>
        </Label>
        <Select
          value={draft.value.timezone}
          onValueChange={(timezone) => draft.set({ timezone })}
          id="timezone"
          className={fieldWidth.md}
          options={timezones.map((zone) => ({ value: zone, label: zone }))}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="locale">
          <Trans>Language</Trans>
        </Label>
        <Select
          value={draft.value.locale}
          onValueChange={(value) => draft.set({ locale: value as LocaleChoice })}
          id="locale"
          className={fieldWidth.sm}
          options={[
            {
              value: WORKSPACE_LOCALE,
              label: t`Workspace default (${LOCALE_NAMES[me.workspace.defaultLocale]})`,
            },
            ...(Object.keys(LOCALE_NAMES) as Locale[]).map((code) => ({
              value: code,
              label: LOCALE_NAMES[code],
            })),
          ]}
        />
      </div>
      {save.error !== null && <ErrorMessage error={save.error} />}
    </SettingsCard>
  )
}

/** Device settings: they apply at once, so there is nothing to save. */
function AppearanceCard() {
  const { t } = useLingui()
  const { theme, setTheme, density, setDensity } = useTheme()
  return (
    <SettingsCard
      title={t`Appearance`}
      description={t`How the app looks on this device. Other devices keep their own.`}
      footerNote={t`Changes apply right away.`}
    >
      <div className="space-y-2">
        <span id="theme-label" className="block font-medium">
          <Trans>Theme</Trans>
        </span>
        <SegmentedControl
          aria-labelledby="theme-label"
          aria-describedby="theme-help"
          value={theme}
          onValueChange={(value) => setTheme(value as ThemeMode)}
        >
          <SegmentedControlItem value="light">
            <Sun aria-hidden="true" />
            {t`Light`}
          </SegmentedControlItem>
          <SegmentedControlItem value="dark">
            <Moon aria-hidden="true" />
            {t`Dark`}
          </SegmentedControlItem>
          <SegmentedControlItem value="system">
            <Monitor aria-hidden="true" />
            {t`System`}
          </SegmentedControlItem>
        </SegmentedControl>
        <p id="theme-help" className="text-sm text-fg-muted">
          <Trans>System follows your device's light or dark setting.</Trans>
        </p>
      </div>
      <div className="space-y-2">
        <span id="density-label" className="block font-medium">
          <Trans>Density</Trans>
        </span>
        <SegmentedControl
          aria-labelledby="density-label"
          aria-describedby="density-help"
          value={density}
          onValueChange={(value) => setDensity(value as Density)}
        >
          <SegmentedControlItem value="comfortable">
            <Rows3 aria-hidden="true" />
            {t`Comfortable`}
          </SegmentedControlItem>
          <SegmentedControlItem value="compact">
            <Rows4 aria-hidden="true" />
            {t`Compact`}
          </SegmentedControlItem>
        </SegmentedControl>
        <p id="density-help" className="text-sm text-fg-muted">
          <Trans>Compact fits more rows on screen with smaller controls.</Trans>
        </p>
      </div>
    </SettingsCard>
  )
}
