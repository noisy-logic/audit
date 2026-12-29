import { Badge } from "@audit/kit/badge"
import { Button } from "@audit/kit/button"
import { SegmentedControl } from "@audit/kit/choice"
import { Input } from "@audit/kit/field"
import { SettingsRow, SettingsSection } from "@audit/kit/settings"
import { Skeleton } from "@audit/kit/skeleton"
import { holds, postFile } from "@audit/web-core/admin"
import { callApi } from "@audit/web-core/api"
import { sessionQuery } from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import Upload from "lucide-solid/icons/upload"
import { createSignal, createUniqueId, Show } from "solid-js"
import { Allowed, applyChange, SettingsScreen, usePending } from "../settings/frame.tsx"
import { useWorkspace } from "./workspace-shared.tsx"

/** Branding: the workspace's name, logo, accent colour and default theme. Saved together. */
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
  const save = (event: SubmitEvent) => {
    event.preventDefault()
    const data = current()
    if (data === undefined) return
    const logoFileId = logo() ?? data.logoFileId
    void run(async () => {
      const ok = await applyChange(
        () =>
          callApi((api) =>
            api.admin.updateBranding({
              payload: {
                name: (name() ?? data.name).trim(),
                accentColor: accent() ?? data.settings.accentColor,
                defaultTheme: theme() ?? data.settings.defaultTheme,
                ...(logoFileId === undefined ? {} : { logoFileId: logoFileId as never }),
              },
            }),
          ).then(refresh),
        t`Branding saved`,
      )
      if (ok) {
        setName(undefined)
        setAccent(undefined)
        setTheme(undefined)
      }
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
            <form onSubmit={save}>
              <SettingsSection
                title={t`Workspace appearance`}
                description={t`How the workspace introduces itself to everyone who signs in.`}
                footer={
                  <Button type="submit" variant="primary" loading={pending()}>
                    {t`Save`}
                  </Button>
                }
              >
                <SettingsRow label={t`Workspace name`} for={nameId}>
                  <Input
                    id={nameId}
                    class="sm:w-72"
                    required
                    maxLength={80}
                    value={name() ?? data().name}
                    onInput={(event) => setName(event.currentTarget.value)}
                  />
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
                      onChange={(event) => {
                        const file = event.currentTarget.files?.[0]
                        if (file === undefined) return
                        void upload(() =>
                          applyChange(
                            async () => {
                              const ref = await postFile<{ id: string }>(
                                "/api/admin/branding/logo",
                                file,
                              )
                              setLogo(ref.id)
                            },
                            t`Logo uploaded. Save to use it.`,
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
                  />
                  <Badge>{accent() ?? data().settings.accentColor}</Badge>
                </SettingsRow>
                <SettingsRow label={t`Default theme`}>
                  <SegmentedControl
                    label={t`Default theme`}
                    value={theme() ?? data().settings.defaultTheme}
                    onChange={(value) => setTheme(value as "light" | "dark" | "system")}
                    options={[
                      { value: "light", label: t`Light` },
                      { value: "dark", label: t`Dark` },
                      { value: "system", label: t`System` },
                    ]}
                  />
                </SettingsRow>
              </SettingsSection>
            </form>
          )}
        </Show>
      </SettingsScreen>
    </Allowed>
  )
}
