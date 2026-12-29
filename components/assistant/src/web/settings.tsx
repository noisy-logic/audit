/**
 * The person's own assistant settings, each topic's title above its rows: AI at all (the one place
 * that stays when they turn it off, to turn it on again), generated answers (disabled, with the
 * reason, while the workspace has them off), doc upkeep and the changes it may make without
 * review. A project's settings hold its weekly digest.
 */
import type { SettingsPanelProps } from "@audit/component-sdk/web"
import { solid } from "@audit/component-sdk/web/solid"
import { Switch as Toggle } from "@audit/kit/choice"
import { SettingsRow, SettingsSection } from "@audit/kit/settings"
import { createSignal, For, Show } from "solid-js"
import { type Availability, keys, type Preferences } from "./api.ts"
import { createQuery, useAssistant } from "./app.tsx"
import type { Word } from "./i18n.ts"

/** The tools that may act without review, and how the person reads them. */
const AUTO_TOOLS: ReadonlyArray<{
  readonly name: string
  readonly label: Word
  readonly help: Word
}> = [
  { name: "link_entities", label: "autoLink", help: "autoLinkHelp" },
  { name: "draft_message", label: "autoDraft", help: "autoDraftHelp" },
]

const Personal = () => {
  const { context, t } = useAssistant()
  const preferences = createQuery(context, () => ({
    queryKey: keys.preferences,
    queryFn: () => context.api.json<Preferences>("GET", "/preferences"),
  }))
  const availability = createQuery(context, () => ({
    queryKey: keys.availability,
    queryFn: () => context.api.json<Availability>("GET", "/availability"),
  }))
  const upkeep = createQuery(context, () => ({
    queryKey: keys.upkeep,
    queryFn: () => context.api.json<{ enabled: boolean }>("GET", "/upkeep"),
  }))
  const [saving, setSaving] = createSignal(false)
  const refresh = () =>
    Promise.all([
      context.queryClient.invalidateQueries({ queryKey: keys.preferences }),
      context.queryClient.invalidateQueries({ queryKey: keys.availability }),
      context.queryClient.invalidateQueries({ queryKey: keys.upkeep }),
    ])
  const change = async (request: () => Promise<unknown>) => {
    setSaving(true)
    try {
      await request()
      context.toast({ title: t("settingsSaved"), tone: "success" })
    } catch (error) {
      context.toast({
        title: t("settingsNotSaved"),
        description: error instanceof Error ? error.message : undefined,
        tone: "error",
      })
    } finally {
      setSaving(false)
      await refresh()
    }
  }
  const patch = (body: Partial<Preferences>) =>
    change(() => context.api.json("PATCH", "/preferences", body))
  const on = () => preferences().data?.enabled !== false
  const workspaceGenerative = () => availability().data?.generativeUiWorkspace !== false
  return (
    <div class="ai-settings">
      <SettingsSection title={t("aiForYou")} description={t("aiForYouDescription")}>
        <SettingsRow label={t("useAi")} description={t("useAiHelp")}>
          <Toggle
            label={t("useAi")}
            hideLabel
            checked={on()}
            disabled={saving() || preferences().data === undefined}
            onChange={(checked) => void patch({ enabled: checked })}
          />
        </SettingsRow>
      </SettingsSection>
      <Show when={on()}>
        <SettingsSection title={t("answers")} description={t("answersDescription")}>
          <SettingsRow
            label={t("generatedAnswers")}
            description={
              workspaceGenerative() ? t("generatedAnswersHelp") : t("generatedAnswersOffWorkspace")
            }
          >
            <Toggle
              label={t("generatedAnswers")}
              hideLabel
              checked={workspaceGenerative() && preferences().data?.generativeUi === true}
              disabled={saving() || !workspaceGenerative() || preferences().data === undefined}
              onChange={(checked) => void patch({ generativeUi: checked })}
            />
          </SettingsRow>
        </SettingsSection>
        <SettingsSection title={t("docUpkeep")} description={t("docUpkeepDescription")}>
          <SettingsRow label={t("docUpkeepSwitch")} description={t("docUpkeepHelp")}>
            <Toggle
              label={t("docUpkeepSwitch")}
              hideLabel
              checked={upkeep().data?.enabled === true}
              disabled={
                saving() ||
                upkeep().data === undefined ||
                availability().data?.features.doc_upkeep === false
              }
              onChange={(checked) =>
                void change(() => context.api.json("PUT", "/upkeep", { enabled: checked }))
              }
            />
          </SettingsRow>
        </SettingsSection>
        <SettingsSection title={t("withoutReview")} description={t("withoutReviewDescription")}>
          <For each={AUTO_TOOLS}>
            {(tool) => {
              const allowed = () =>
                preferences().data?.autoApproveTools.includes(tool.name) === true
              return (
                <SettingsRow label={t(tool.label)} description={t(tool.help)}>
                  <Toggle
                    label={t(tool.label)}
                    hideLabel
                    checked={allowed()}
                    disabled={saving() || preferences().data === undefined}
                    onChange={(checked) => {
                      const current = preferences().data?.autoApproveTools ?? []
                      void patch({
                        autoApproveTools: checked
                          ? [...current, tool.name]
                          : current.filter((name) => name !== tool.name),
                      })
                    }}
                  />
                </SettingsRow>
              )
            }}
          </For>
        </SettingsSection>
      </Show>
    </div>
  )
}

/** A project's weekly digest, for those who may change the project's settings. */
const Project = (props: { readonly projectId: string }) => {
  const { context, t } = useAssistant()
  const digest = createQuery(context, () => ({
    queryKey: ["assistant", "digest", props.projectId],
    queryFn: () =>
      context.api.json<{ enabled: boolean }>("GET", `/projects/${props.projectId}/digest`),
  }))
  return (
    <SettingsSection title={t("digest")} description={t("digestDescription")}>
      <SettingsRow label={t("digestSwitch")} description={t("digestHelp")}>
        <Toggle
          label={t("digestSwitch")}
          hideLabel
          checked={digest().data?.enabled === true}
          disabled={digest().data === undefined}
          onChange={async (checked) => {
            try {
              await context.api.json("PUT", `/projects/${props.projectId}/digest`, {
                enabled: checked,
              })
              context.toast({ title: t("settingsSaved"), tone: "success" })
            } catch (error) {
              context.toast({
                title: t("settingsNotSaved"),
                description: error instanceof Error ? error.message : undefined,
                tone: "error",
              })
            }
            await context.queryClient.invalidateQueries({
              queryKey: ["assistant", "digest", props.projectId],
            })
          }}
        />
      </SettingsRow>
    </SettingsSection>
  )
}

const Settings = (props: SettingsPanelProps) => (
  <Show when={props.scope === "project" && props.projectId} fallback={<Personal />} keyed>
    {(projectId) => <Project projectId={projectId} />}
  </Show>
)

export default solid(Settings)
