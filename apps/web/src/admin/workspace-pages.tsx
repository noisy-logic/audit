import type { Locale, Workspace, WorkspaceSettings } from "@audit/domain/identity/schema"
import { Badge } from "@audit/kit/badge"
import { Button } from "@audit/kit/button"
import { SegmentedControl, Switch } from "@audit/kit/choice"
import { Input, NumberField } from "@audit/kit/field"
import { MetricGroup, MetricTile } from "@audit/kit/metric"
import { Select } from "@audit/kit/select"
import { DefinitionList, SettingsRow, SettingsSection } from "@audit/kit/settings"
import { Skeleton } from "@audit/kit/skeleton"
import { holds, postFile } from "@audit/web-core/admin"
import { callApi } from "@audit/web-core/api"
import { formatBytes } from "@audit/web-core/format"
import { i18n } from "@audit/web-core/i18n"
import { adminOverviewQuery, keys, sessionQuery, workspaceQuery } from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import ShieldCheck from "lucide-solid/icons/shield-check"
import Upload from "lucide-solid/icons/upload"
import { createSignal, createUniqueId, Show, type JSX } from "solid-js"
import { Allowed, applyChange, LoadFailed, SettingsScreen, usePending } from "../settings/frame.tsx"

/** The overview: the workspace's numbers at a glance, and the trail's integrity. */
export const AdminOverviewPage = () => {
  const session = useQuery(() => sessionQuery)
  const overview = useQuery(() => ({
    ...adminOverviewQuery,
    enabled: holds(session.data ?? undefined, "workspace.settings"),
  }))
  const [verify, setVerify] = createSignal<string>()
  const [pending, run] = usePending()

  const check = () =>
    run(async () => {
      try {
        const result = await callApi((api) => api.trail.verify())
        setVerify(
          result.ok
            ? t`Chain intact (${result.checked ?? 0} checked)`
            : t`Chain broken at sequence ${result.firstBrokenPos ?? "?"}`,
        )
      } catch {
        setVerify(t`Could not verify the trail. Try again.`)
      }
    })

  return (
    <Allowed when={holds(session.data ?? undefined, "workspace.settings")} title={t`Overview`}>
      <SettingsScreen title={t`Overview`} description={t`The workspace at a glance.`} wide>
        <Show
          when={!overview.isError}
          fallback={<LoadFailed onRetry={() => void overview.refetch()} />}
        >
          <Show when={overview.data} fallback={<Skeleton class="h-32 w-full rounded-lg" />}>
            {(data) => (
              <>
                <MetricGroup>
                  <MetricTile label={t`Members`} value={String(data().members)} />
                  <MetricTile
                    label={t`Owners and admins`}
                    value={String(data().owners + data().admins)}
                  />
                  <MetricTile label={t`Pending invites`} value={String(data().pendingInvites)} />
                  <MetricTile
                    label={t`Storage used`}
                    value={formatBytes(i18n.locale, data().storage.usedBytes)}
                    unit={t`of ${formatBytes(i18n.locale, data().storage.quotaBytes)}`}
                  />
                </MetricGroup>
                <SettingsSection
                  title={t`Status`}
                  description={t`How the workspace is set up today.`}
                >
                  <div class="px-4 py-3">
                    <DefinitionList
                      items={[
                        {
                          term: t`Email`,
                          value: data().emailEnabled ? t`Enabled` : t`Not configured`,
                        },
                        {
                          term: t`Sign-up`,
                          value:
                            data().signupPolicy.mode === "closed"
                              ? t`By invitation only`
                              : t`Open to ${data().signupPolicy.domains.join(", ")}`,
                        },
                        {
                          term: t`Upload limit`,
                          value: formatBytes(i18n.locale, data().storage.uploadLimitBytes),
                        },
                        {
                          term: t`Version`,
                          value: `${data().version}${data().gitSha === null ? "" : ` (${data().gitSha!.slice(0, 7)})`}`,
                        },
                      ]}
                    />
                  </div>
                </SettingsSection>
                <SettingsSection
                  title={t`Audit log`}
                  description={t`${data().trailEvents} events recorded. Each links to the one before, so a changed entry shows.`}
                >
                  <SettingsRow label={t`Integrity`} description={verify()}>
                    <Button icon={ShieldCheck} loading={pending()} onClick={() => void check()}>
                      {t`Verify integrity`}
                    </Button>
                  </SettingsRow>
                </SettingsSection>
              </>
            )}
          </Show>
        </Show>
      </SettingsScreen>
    </Allowed>
  )
}

/** Reads the workspace and offers a function that saves one change of its settings at once. */
const useWorkspace = () => {
  const queryClient = useQueryClient()
  const workspace = useQuery(() => workspaceQuery)
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: keys.workspace }),
      queryClient.invalidateQueries({ queryKey: keys.session }),
    ])
  const save = (
    change: (current: Workspace) => Parameters<typeof updateWorkspace>[0],
    success = t`Saved`,
  ) => {
    const current = workspace.data
    if (current === undefined) return Promise.resolve(false)
    return applyChange(() => updateWorkspace(change(current)).then(refresh), success)
  }
  return { workspace, save, refresh }
}

const updateWorkspace = (payload: {
  name?: string
  settings?: WorkspaceSettings
  signupPolicy?: Workspace["signupPolicy"]
  searchConfig?: Workspace["searchConfig"]
}) => callApi((api) => api.workspace.update({ payload }))

const LANGUAGES: ReadonlyArray<{ value: Locale; label: string }> = [
  { value: "en", label: "English" },
  { value: "es", label: "Español" },
  { value: "pt-BR", label: "Português (Brasil)" },
]

/** A number of days saved with its section's Save. */
const DaysRow = (props: {
  label: string
  description?: JSX.Element
  value: number | null
  min: number
  max: number
  onInput: (value: number | null) => void
}) => (
  <div class="px-4 py-3">
    <NumberField
      label={props.label}
      help={props.description}
      class="sm:max-w-60"
      value={props.value ?? undefined}
      min={props.min}
      max={props.max}
      onChange={(value) => props.onInput(Number.isFinite(value) ? value : null)}
    />
  </div>
)

/** Workspace: who may invite, defaults for new people, sessions, search language and the editor. */
export const AdminWorkspacePage = () => {
  const session = useQuery(() => sessionQuery)
  const { workspace, save } = useWorkspace()
  const queryClient = useQueryClient()
  const [days, setDays] = createSignal<{ sessionDays?: number; idleDays?: number }>({})
  const [pending, run] = usePending()
  const setting = <K extends keyof WorkspaceSettings>(key: K, value: WorkspaceSettings[K]) =>
    void save((current) => ({ settings: { ...current.settings, [key]: value } }))

  return (
    <Allowed when={holds(session.data ?? undefined, "workspace.settings")} title={t`Workspace`}>
      <SettingsScreen
        title={t`Workspace`}
        description={t`Changing these affects new sessions and the look of the app for everyone.`}
      >
        <Show
          when={!workspace.isError}
          fallback={<LoadFailed onRetry={() => void workspace.refetch()} />}
        >
          <Show when={workspace.data} fallback={<Skeleton class="h-64 w-full rounded-lg" />}>
            {(data) => (
              <>
                <SettingsSection
                  title={t`People`}
                  description={t`Who may bring others in and what they must use to sign in.`}
                >
                  <SettingsRow
                    label={t`Members can invite others`}
                    description={t`As members or guests; only admins invite admins.`}
                  >
                    <Switch
                      label={t`Members can invite others`}
                      hideLabel
                      checked={data().settings.membersCanInvite}
                      onChange={(on) => setting("membersCanInvite", on)}
                    />
                  </SettingsRow>
                  <SettingsRow
                    label={t`Two-factor policy`}
                    description={t`People it applies to set it up the next time they sign in.`}
                  >
                    <Select
                      label={t`Two-factor policy`}
                      hideLabel
                      class="sm:w-60"
                      value={data().settings.twoFactorPolicy}
                      options={[
                        { value: "off", label: t`Optional for everyone` },
                        { value: "admins", label: t`Required for owners and admins` },
                        { value: "everyone", label: t`Required for everyone` },
                      ]}
                      onChange={(value) =>
                        setting("twoFactorPolicy", value as WorkspaceSettings["twoFactorPolicy"])
                      }
                    />
                  </SettingsRow>
                </SettingsSection>

                <SettingsSection
                  title={t`Defaults`}
                  description={t`What people see until they choose for themselves.`}
                >
                  <SettingsRow label={t`Default language`}>
                    <Select
                      label={t`Default language`}
                      hideLabel
                      class="sm:w-60"
                      value={data().settings.defaultLocale}
                      options={LANGUAGES}
                      onChange={(value) => setting("defaultLocale", value as Locale)}
                    />
                  </SettingsRow>
                  <SettingsRow
                    label={t`Search language`}
                    description={t`How words are matched in search: plural forms, accents.`}
                  >
                    <Select
                      label={t`Search language`}
                      hideLabel
                      class="sm:w-60"
                      value={data().searchConfig}
                      options={[
                        { value: "english", label: "English" },
                        { value: "spanish", label: "Español" },
                        { value: "portuguese", label: "Português" },
                      ]}
                      onChange={(value) =>
                        void save(() => ({ searchConfig: value as Workspace["searchConfig"] }))
                      }
                    />
                  </SettingsRow>
                </SettingsSection>

                <form
                  onSubmit={(event) => {
                    event.preventDefault()
                    void run(async () => {
                      if (
                        await save((current) => ({
                          settings: { ...current.settings, ...days() },
                        }))
                      )
                        setDays({})
                    })
                  }}
                >
                  <SettingsSection
                    title={t`Sessions`}
                    description={t`How long people stay signed in. Applies to new sessions.`}
                    footer={
                      <Button
                        type="submit"
                        variant="primary"
                        disabled={Object.keys(days()).length === 0}
                        loading={pending()}
                      >
                        {t`Save`}
                      </Button>
                    }
                  >
                    <DaysRow
                      label={t`Session length in days`}
                      value={days().sessionDays ?? data().settings.sessionDays}
                      min={1}
                      max={365}
                      onInput={(value) =>
                        value !== null && setDays((current) => ({ ...current, sessionDays: value }))
                      }
                    />
                    <DaysRow
                      label={t`Idle timeout in days`}
                      description={t`A session unused this long ends.`}
                      value={days().idleDays ?? data().settings.idleDays}
                      min={1}
                      max={90}
                      onInput={(value) =>
                        value !== null && setDays((current) => ({ ...current, idleDays: value }))
                      }
                    />
                  </SettingsSection>
                </form>

                <SettingsSection
                  title={t`Editor`}
                  description={t`Editing features people in the workspace can turn on for themselves.`}
                >
                  <SettingsRow
                    label={t`Source mode`}
                    description={t`Lets people who opt in edit docs as Markdown.`}
                  >
                    <Switch
                      label={t`Source mode`}
                      hideLabel
                      checked={data().settings.editor?.sourceMode ?? false}
                      onChange={(on) =>
                        void applyChange(
                          () =>
                            callApi((api) =>
                              api.admin.updateEditor({ payload: { sourceMode: on } }),
                            ).then(() =>
                              Promise.all([
                                queryClient.invalidateQueries({ queryKey: keys.workspace }),
                                queryClient.invalidateQueries({ queryKey: keys.session }),
                              ]),
                            ),
                          on ? t`Source mode allowed` : t`Source mode turned off`,
                        )
                      }
                    />
                  </SettingsRow>
                </SettingsSection>
              </>
            )}
          </Show>
        </Show>
      </SettingsScreen>
    </Allowed>
  )
}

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

/** Retention: how long the audit log, deleted items and messages are kept. */
export const AdminRetentionPage = () => {
  const session = useQuery(() => sessionQuery)
  const { workspace, refresh } = useWorkspace()
  const [typed, setTyped] = createSignal<{
    trail?: number
    deleted?: number
    messages?: number | null
  }>({})
  const [pending, run] = usePending()

  const save = (event: SubmitEvent) => {
    event.preventDefault()
    const data = workspace.data
    if (data === undefined) return
    const values = typed()
    void run(async () => {
      const ok = await applyChange(
        async () => {
          await callApi((api) =>
            api.admin.updateRetention({
              payload: {
                trailRetentionDays: values.trail ?? data.settings.trailRetentionDays,
                softDeleteRetentionDays:
                  values.deleted ?? data.settings.softDeleteRetentionDays ?? 30,
              },
            }),
          )
          if (values.messages !== undefined) {
            await updateWorkspace({
              settings: { ...data.settings, messageRetentionDays: values.messages },
            })
          }
          await refresh()
        },
        t`Retention saved`,
      )
      if (ok) setTyped({})
    })
  }

  return (
    <Allowed when={holds(session.data ?? undefined, "workspace.settings")} title={t`Retention`}>
      <SettingsScreen
        title={t`Retention`}
        description={t`How long records are kept before they are removed for good.`}
      >
        <Show when={workspace.data} fallback={<Skeleton class="h-48 w-full rounded-lg" />}>
          {(data) => (
            <form onSubmit={save}>
              <SettingsSection
                title={t`Retention periods`}
                description={t`Shorter periods free space; removed records cannot come back.`}
                footer={
                  <Button
                    type="submit"
                    variant="primary"
                    disabled={Object.keys(typed()).length === 0}
                    loading={pending()}
                  >
                    {t`Save`}
                  </Button>
                }
              >
                <DaysRow
                  label={t`Audit log, in days`}
                  description={t`At least 30.`}
                  value={typed().trail ?? data().settings.trailRetentionDays}
                  min={30}
                  max={3650}
                  onInput={(value) =>
                    value !== null && setTyped((current) => ({ ...current, trail: value }))
                  }
                />
                <DaysRow
                  label={t`Deleted items, in days`}
                  description={t`Deleted projects, docs and files can be restored until then.`}
                  value={typed().deleted ?? data().settings.softDeleteRetentionDays ?? 30}
                  min={1}
                  max={3650}
                  onInput={(value) =>
                    value !== null && setTyped((current) => ({ ...current, deleted: value }))
                  }
                />
                <DaysRow
                  label={t`Chat messages, in days`}
                  description={t`Leave message retention empty to keep messages indefinitely.`}
                  value={
                    typed().messages === undefined
                      ? data().settings.messageRetentionDays
                      : typed().messages!
                  }
                  min={1}
                  max={3650}
                  onInput={(value) => setTyped((current) => ({ ...current, messages: value }))}
                />
              </SettingsSection>
            </form>
          )}
        </Show>
      </SettingsScreen>
    </Allowed>
  )
}
