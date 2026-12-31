import { Badge } from "@audit/kit/badge"
import { Button } from "@audit/kit/button"
import { SegmentedControl } from "@audit/kit/choice"
import { Input } from "@audit/kit/field"
import { SettingsRow, SettingsSection } from "@audit/kit/settings"
import { Skeleton } from "@audit/kit/skeleton"
import { holds } from "@audit/web-core/admin"
import { uploadBrandingLogo } from "@audit/web-core/upload"
import { callApi } from "@audit/web-core/api"
import { sessionQuery } from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import Upload from "lucide-solid/icons/upload"
import { createSignal, createUniqueId, Show } from "solid-js"
import { Allowed, applyChange, SettingsScreen, usePending } from "../settings/frame.tsx"
import { useWorkspace } from "./workspace-shared.tsx"

/**
 * Branding: the workspace's name, logo, accent colour and default theme. A picker and an upload
 * apply at once; the name has its own Save.
 */
export const AdminBrandingPage = () => {
  const session = useQuery(() => sessionQuery)
  const { workspace, refresh } = useWorkspace()
  const nameId = createUniqueId()
  const colorId = createUniqueId()
  const [name, setName] = createSignal<string>()
  const [accent, setAccent] = createSignal<string>()
  const [theme, setTheme] = createSignal<"light" | "dark" | "system">()
  const [logo, setLogo] = createSignal<string>()
  const [pending, run] = usePending()
  const [uploading, upload] = usePending()

  const current = () => workspace.data
  type Branding = {
    name: string
    accentColor: string
    defaultTheme: "light" | "dark" | "system"
    logoFileId?: string
  }
  /** Saves one change over what is saved. */
  const saveBranding = async (change: Partial<Branding>) => {
    const data = current()
    if (data === undefined) return
    const logoFileId = change.logoFileId ?? data.logoFileId
    await callApi((api) =>
      api.admin.updateBranding({
        payload: {
          name: (change.name ?? data.name).trim(),
          accentColor: change.accentColor ?? data.settings.accentColor,
          defaultTheme: change.defaultTheme ?? data.settings.defaultTheme,
          ...(logoFileId === undefined || logoFileId === null
            ? {}
            : { logoFileId: logoFileId as never }),
        },
      }),
    )
    await refresh()
  }
  const apply = (change: Partial<Branding>, success: string) =>
    applyChange(() => saveBranding(change), success)
  const saveName = (event: SubmitEvent) => {
    event.preventDefault()
    const typed = name()
    if (typed === undefined) return
    void run(async () => {
      if (await apply({ name: typed }, t`Name saved`)) setName(undefined)
    })
  }

  return (
    <Allowed when={holds(session.data ?? undefined, "workspace.settings")} title={t`Branding`}>
      <SettingsScreen
        title={t`Branding`}
        description={t`Applies to the sign-in page and the app shell.`}
      >
        <Show when={current()} fallback={<Skeleton class="h-64 w-full rounded-lg" />}>
          {(data) => (
            <SettingsSection
              title={t`Workspace appearance`}
              description={t`How the workspace introduces itself to everyone who signs in.`}
            >
              <SettingsRow label={t`Workspace name`} for={nameId}>
                <form class="flex w-full gap-2 sm:w-auto" onSubmit={saveName}>
                  <Input
                    id={nameId}
                    class="sm:w-72"
                    required
                    maxLength={80}
                    value={name() ?? data().name}
                    onInput={(event) => setName(event.currentTarget.value)}
                  />
                  <Button
                    type="submit"
                    loading={pending()}
                    disabled={name() === undefined || name()!.trim() === data().name}
                  >
                    {t`Save`}
                  </Button>
                </form>
              </SettingsRow>
              <SettingsRow
                label={t`Logo`}
                description={t`PNG, JPEG, GIF or WebP, up to 2 MB. Shown in the app shell and on the sign-in page.`}
              >
                <Show when={logo() ?? data().logoFileId}>
                  {(id) => (
                    <img src={`/files/${id()}`} alt="" class="size-9 rounded-md object-contain" />
                  )}
                </Show>
                <label class="inline-flex">
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/gif,image/webp"
                    class="sr-only"
                    // "Upload logo" opens it: one tab stop, the visible one.
                    tabIndex={-1}
                    onChange={(event) => {
                      const file = event.currentTarget.files?.[0]
                      if (file === undefined) return
                      void upload(() =>
                        applyChange(
                          async () => {
                            const id = (await uploadBrandingLogo(file)).id
                            setLogo(id)
                            await saveBranding({ logoFileId: id })
                          },
                          t`Logo saved`,
                        ),
                      )
                    }}
                  />
                  <Button
                    icon={Upload}
                    loading={uploading()}
                    onClick={(event) =>
                      (event.currentTarget.previousElementSibling as HTMLInputElement).click()
                    }
                  >
                    {t`Upload logo`}
                  </Button>
                </label>
              </SettingsRow>
              <SettingsRow label={t`Accent colour`} for={colorId}>
                <input
                  id={colorId}
                  type="color"
                  class="h-9 w-14 cursor-pointer rounded-md ring-1 ring-line"
                  value={accent() ?? data().settings.accentColor}
                  onInput={(event) => setAccent(event.currentTarget.value)}
                  // Applied once the colour is chosen (the picker closes), not on every move.
                  onChange={(event) => {
                    const accentColor = event.currentTarget.value
                    void apply({ accentColor }, t`Accent colour saved`).then(() =>
                      setAccent(undefined),
                    )
                  }}
                />
                <Badge>{accent() ?? data().settings.accentColor}</Badge>
              </SettingsRow>
              <SettingsRow label={t`Default theme`}>
                <SegmentedControl
                  label={t`Default theme`}
                  value={theme() ?? data().settings.defaultTheme}
                  onChange={(value) => {
                    const defaultTheme = value as "light" | "dark" | "system"
                    setTheme(defaultTheme)
                    void apply({ defaultTheme }, t`Default theme saved`).then(() =>
                      setTheme(undefined),
                    )
                  }}
                  options={[
                    { value: "light", label: t`Light` },
                    { value: "dark", label: t`Dark` },
                    { value: "system", label: t`System` },
                  ]}
                />
              </SettingsRow>
            </SettingsSection>
          )}
        </Show>
      </SettingsScreen>
    </Allowed>
  )
}
