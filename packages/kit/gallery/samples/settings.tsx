import Settings from "lucide-solid/icons/settings"
import { createSignal, type JSX } from "solid-js"
import { Button } from "../../src/button.tsx"
import { SegmentedControl, Switch } from "../../src/choice.tsx"
import { TypedConfirmDialog } from "../../src/dialog.tsx"
import { Input, NumberField } from "../../src/field.tsx"
import { PageHeader } from "../../src/page.tsx"
import { cx, page } from "../../src/recipes.ts"
import { Combobox, Select } from "../../src/select.tsx"
import { SettingsRow, SettingsSection } from "../../src/settings.tsx"
import { Tabs } from "../../src/tabs.tsx"
import { toast } from "../../src/toast.tsx"

const zones = [
  "Europe/Lisbon",
  "Europe/Berlin",
  "America/Sao_Paulo",
  "America/New_York",
  "Asia/Tokyo",
  "UTC",
].map((zone) => ({
  value: zone,
  label: zone.replace("_", " "),
}))

/** A switch that saves at once and says so. */
const InstantSwitch = (props: {
  label: string
  checked: boolean
  onChange: (on: boolean) => void
}) => (
  <Switch
    label={props.label}
    hideLabel
    checked={props.checked}
    onChange={(on) => {
      props.onChange(on)
      toast({ title: `${props.label} ${on ? "on" : "off"}`, tone: "success" })
    }}
  />
)

const Footer = (props: { children: JSX.Element }) => (
  <div class="ms-auto flex items-center gap-2">{props.children}</div>
)

export const SettingsSample = () => {
  const [name, setName] = createSignal("Northwind")
  const [slug, setSlug] = createSignal("northwind")
  const [language, setLanguage] = createSignal("en")
  const [zone, setZone] = createSignal<string | undefined>("Europe/Lisbon")
  const [theme, setTheme] = createSignal("system")
  const [digest, setDigest] = createSignal(true)
  const [mentions, setMentions] = createSignal(true)
  const [push, setPush] = createSignal(false)
  const [twoFactor, setTwoFactor] = createSignal(true)
  const [session, setSession] = createSignal(14)
  const [del, setDel] = createSignal(false)
  return (
    <div class={cx(page.frame, page.settings)}>
      <PageHeader
        icon={Settings}
        title="Workspace settings"
        description="Apply to everyone in Northwind. Your own preferences are in your profile."
      />
      <Tabs
        class="mt-6"
        label="Settings sections"
        value="general"
        items={[
          { value: "general", label: "General" },
          { value: "members", label: "Members", count: 8 },
          { value: "security", label: "Security" },
          { value: "billing", label: "Billing" },
        ]}
      />
      <div class="mt-6 flex flex-col gap-6">
        <SettingsSection
          title="General"
          footer={
            <Footer>
              <span class="text-xs text-fg-subtle">Unsaved changes</span>
              <Button size="sm" onClick={() => setName("Northwind")}>
                Discard
              </Button>
              <Button
                size="sm"
                variant="primary"
                onClick={() => toast({ title: "General settings saved", tone: "success" })}
              >
                Save
              </Button>
            </Footer>
          }
        >
          <SettingsRow
            label="Workspace name"
            description="Shown in the sidebar, emails and invitations."
            for="ws-name"
          >
            <Input
              id="ws-name"
              value={name()}
              onInput={(event) => setName(event.currentTarget.value)}
              class="sm:w-72"
            />
          </SettingsRow>
          <SettingsRow
            label="Address"
            description="Changing it breaks old links to this workspace."
            for="ws-slug"
          >
            <Input
              id="ws-slug"
              value={slug()}
              onInput={(event) => setSlug(event.currentTarget.value)}
              class="sm:w-72"
              end={<span class="text-base text-fg-subtle">.audit.app</span>}
            />
          </SettingsRow>
          <SettingsRow
            label="Default language"
            description="For new members and for emails to people without an account."
          >
            <Select
              label="Default language"
              hideLabel
              class="w-full sm:w-56"
              value={language()}
              onChange={setLanguage}
              options={[
                { value: "en", label: "English" },
                { value: "pt-BR", label: "Português (Brasil)" },
                { value: "es", label: "Español" },
              ]}
            />
          </SettingsRow>
          <SettingsRow
            label="Time zone"
            description="Due dates and daily notes start at midnight here."
          >
            <Combobox
              label="Time zone"
              hideLabel
              class="w-full sm:w-56"
              options={zones}
              value={zone()}
              onChange={setZone}
            />
          </SettingsRow>
          <SettingsRow label="Appearance" description="Members can still choose their own.">
            <SegmentedControl
              label="Appearance"
              value={theme()}
              onChange={setTheme}
              options={[
                { value: "light", label: "Light" },
                { value: "dark", label: "Dark" },
                { value: "system", label: "System" },
              ]}
            />
          </SettingsRow>
        </SettingsSection>
        <SettingsSection title="Notifications">
          <SettingsRow
            label="Daily digest"
            description="One email at 08:00 with what changed in your projects."
            labelId="digest"
          >
            <InstantSwitch label="Daily digest" checked={digest()} onChange={setDigest} />
          </SettingsRow>
          <SettingsRow
            label="Mentions"
            description="An email when someone mentions you and you have not seen it in 10 minutes."
          >
            <InstantSwitch label="Mentions" checked={mentions()} onChange={setMentions} />
          </SettingsRow>
          <SettingsRow
            label="Push notifications"
            description="On this device only. Your browser asks for permission first."
          >
            <InstantSwitch label="Push notifications" checked={push()} onChange={setPush} />
          </SettingsRow>
        </SettingsSection>
        <SettingsSection title="Security">
          <SettingsRow
            label="Require two-factor authentication"
            description="Members without it are asked to set it up at their next sign-in."
          >
            <InstantSwitch
              label="Require two-factor authentication"
              checked={twoFactor()}
              onChange={setTwoFactor}
            />
          </SettingsRow>
          <SettingsRow
            label="Session length"
            description="People sign in again after this many days without activity."
          >
            <NumberField
              label={<span class="sr-only">Session length</span>}
              value={session()}
              onChange={setSession}
              min={1}
              max={90}
              unit="days"
              class="w-full sm:w-44"
            />
          </SettingsRow>
        </SettingsSection>
        <SettingsSection title="Danger zone">
          <SettingsRow
            label="Transfer ownership"
            description="Make another admin the owner. You become an admin."
          >
            <Button>Transfer</Button>
          </SettingsRow>
          <SettingsRow
            label="Delete workspace"
            description="Deletes every project, document, message and file. This cannot be undone."
          >
            <Button variant="secondary-destructive" onClick={() => setDel(true)}>
              Delete workspace
            </Button>
          </SettingsRow>
        </SettingsSection>
      </div>
      <TypedConfirmDialog
        open={del()}
        onOpenChange={setDel}
        title="Delete Northwind?"
        description="Every project, document, message and file is deleted for all 8 members."
        confirmLabel="Delete workspace"
        name="northwind"
        onConfirm={() => {}}
      />
    </div>
  )
}
