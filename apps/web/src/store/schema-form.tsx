import type { SettingField } from "@audit/domain/components/manifest"
import type { ProjectId } from "@audit/domain/ids"
import { Button } from "@audit/kit/button"
import { Switch } from "@audit/kit/choice"
import { Input, Textarea } from "@audit/kit/field"
import { Combobox, MultiSelect, Select } from "@audit/kit/select"
import { SettingsRow, SettingsSection } from "@audit/kit/settings"
import { SkeletonText } from "@audit/kit/skeleton"
import {
  componentSettingsQuery,
  saveComponentSettings,
  type SettingsScope,
} from "@audit/web-core/admin"
import { localized } from "@audit/web-core/extensions/text"
import { i18n } from "@audit/web-core/i18n"
import { boardsQuery, membersQuery, projectsQuery } from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import {
  createSignal,
  createUniqueId,
  For,
  Match,
  Show,
  Switch as Choose,
  type JSX,
} from "solid-js"
import { applyChange, usePending } from "../settings/frame.tsx"
import { ChannelPicker } from "./channel-picker.tsx"

/** The "None" of a column picker: the kit's select reads an empty value as nothing chosen. */
const NO_COLUMN = "none"

/** Fields typed into: they wait for the card's Save. Every other kind applies at once. */
const TYPED: ReadonlySet<SettingField["type"]> = new Set([
  "string",
  "text",
  "url",
  "number",
  "secret",
])

/**
 * The settings a component declares in its manifest for one scope, drawn by the host from the
 * schema and saved together. Draws nothing when the component declares none for the scope. A
 * component's own settings panel (its web module) is drawn by the component runtime below it.
 */
export const SchemaSettingsForm = (props: {
  componentId: string
  scope: SettingsScope
  projectId?: ProjectId
  /** The section's title; the component's name by default. */
  title?: JSX.Element
}) => {
  const queryClient = useQueryClient()
  const view = useQuery(() => ({
    ...componentSettingsQuery(props.scope, props.componentId, props.projectId),
    retry: false,
  }))
  const members = useQuery(() => membersQuery)
  const projects = useQuery(() => projectsQuery)
  const [typed, setTyped] = createSignal<Record<string, unknown>>({})
  const [pending, run] = usePending()
  // The server checks each value against the manifest; the host only draws what it declared.
  // Nothing here is read while pending: this form sits in pages and dialogs that are already on the
  // screen, and a read before the answer suspends the boundary that holds them.
  const loaded = () => (view.isPending ? undefined : view.data)
  const fields = () => (loaded()?.fields ?? []) as ReadonlyArray<SettingField>
  // Only a project's form has columns, and only one with a `column` field asks for its boards.
  const boards = useQuery(() => ({
    ...boardsQuery(props.projectId ?? ("" as ProjectId)),
    enabled: props.projectId !== undefined && fields().some((field) => field.type === "column"),
  }))
  const columnOptions = () => {
    const list = (boards.isPending ? undefined : boards.data) ?? []
    return [
      { value: NO_COLUMN, label: t`None` },
      ...list.flatMap((board) =>
        board.columns.map((column) => ({
          value: column.id,
          label: list.length > 1 ? `${board.name} · ${column.name}` : column.name,
        })),
      ),
    ]
  }
  const valueOf = (field: SettingField) =>
    field.key in typed() ? typed()[field.key] : (loaded()?.values[field.key] ?? field.default)
  const set = (key: string, value: unknown) => setTyped((current) => ({ ...current, [key]: value }))
  const text = (value: SettingField["label"]) => localized(value, i18n.locale)

  // A switch or a picker applies at once and says so; typed text waits for Save.
  const applyNow = (key: string, value: unknown) => {
    // A picker redrawn with new options says its value again: what is stored is not saved again.
    const stored = loaded()?.values[key] ?? fields().find((field) => field.key === key)?.default
    if (!(key in typed()) && JSON.stringify(stored ?? null) === JSON.stringify(value ?? null))
      return
    set(key, value)
    void run(async () => {
      await applyChange(
        () =>
          saveComponentSettings(
            props.scope,
            props.componentId,
            { [key]: value },
            props.projectId,
          ).then((saved) =>
            queryClient.setQueryData(
              componentSettingsQuery(props.scope, props.componentId, props.projectId).queryKey,
              saved,
            ),
          ),
        t`Saved`,
      )
      // Saved, the stored value shows; refused, it goes back to it.
      setTyped((current) => {
        const rest = { ...current }
        delete rest[key]
        return rest
      })
    })
  }

  const save = (event: SubmitEvent) => {
    event.preventDefault()
    void run(async () => {
      const ok = await applyChange(
        () =>
          saveComponentSettings(props.scope, props.componentId, typed(), props.projectId).then(
            (saved) =>
              queryClient.setQueryData(
                componentSettingsQuery(props.scope, props.componentId, props.projectId).queryKey,
                saved,
              ),
          ),
        t`Settings saved`,
      )
      if (ok) setTyped({})
    })
  }

  return (
    <Show
      when={fields().length > 0}
      fallback={
        <Show when={view.isPending && view.isFetching}>
          <SkeletonText lines={3} />
        </Show>
      }
    >
      <form onSubmit={save}>
        <SettingsSection
          title={props.title ?? props.componentId}
          description={
            props.scope === "project"
              ? t`How it works in this project.`
              : props.scope === "user"
                ? t`How it works for you.`
                : t`How it works in the workspace.`
          }
          // Switches and pickers apply at once: without a typed field there is no Save, and no footer.
          footer={
            fields().some((field) => TYPED.has(field.type)) ? (
              <Button
                type="submit"
                variant="primary"
                disabled={Object.keys(typed()).length === 0}
                loading={pending()}
              >
                {t`Save`}
              </Button>
            ) : undefined
          }
        >
          <For each={fields()}>
            {(field) => {
              const id = createUniqueId()
              const options = () =>
                (field.options ?? []).map((option) => ({
                  value: option.value,
                  label: text(option.label),
                }))
              const secretSet = () => loaded()?.secrets[field.key] === true
              return (
                <SettingsRow
                  label={text(field.label)}
                  description={field.help === undefined ? undefined : text(field.help)}
                  for={id}
                  stacked={field.type === "text"}
                >
                  <Choose
                    fallback={
                      <Input
                        id={id}
                        class="sm:w-72"
                        type={
                          field.type === "url" ? "url" : field.type === "number" ? "number" : "text"
                        }
                        required={field.required === true}
                        value={String(valueOf(field) ?? "")}
                        onInput={(event) =>
                          set(
                            field.key,
                            field.type === "number"
                              ? Number(event.currentTarget.value)
                              : event.currentTarget.value,
                          )
                        }
                      />
                    }
                  >
                    <Match when={field.type === "boolean"}>
                      <Switch
                        label={text(field.label)}
                        hideLabel
                        checked={valueOf(field) === true}
                        onChange={(on) => applyNow(field.key, on)}
                      />
                    </Match>
                    <Match when={field.type === "text"}>
                      <Textarea
                        id={id}
                        rows={4}
                        class="w-full"
                        value={String(valueOf(field) ?? "")}
                        onInput={(event) => set(field.key, event.currentTarget.value)}
                      />
                    </Match>
                    <Match when={field.type === "secret"}>
                      <Input
                        id={id}
                        type="password"
                        class="sm:w-72"
                        autocomplete="off"
                        placeholder={secretSet() ? t`Set; leave empty to keep it` : undefined}
                        value={String(typed()[field.key] ?? "")}
                        onInput={(event) => set(field.key, event.currentTarget.value)}
                      />
                    </Match>
                    <Match when={field.type === "column"}>
                      <Select
                        label={text(field.label)}
                        hideLabel
                        class="sm:w-72"
                        value={String(valueOf(field) ?? NO_COLUMN)}
                        options={columnOptions()}
                        onChange={(value) =>
                          applyNow(field.key, value === NO_COLUMN ? null : value)
                        }
                      />
                    </Match>
                    <Match when={field.type === "select"}>
                      <Select
                        label={text(field.label)}
                        hideLabel
                        class="sm:w-60"
                        value={valueOf(field) as string | undefined}
                        options={options()}
                        onChange={(value) => applyNow(field.key, value)}
                      />
                    </Match>
                    <Match when={field.type === "multiselect"}>
                      <MultiSelect
                        label={text(field.label)}
                        hideLabel
                        class="sm:w-72"
                        value={(valueOf(field) as ReadonlyArray<string> | undefined) ?? []}
                        options={options()}
                        onChange={(value) => applyNow(field.key, value)}
                      />
                    </Match>
                    <Match when={field.type === "channel"}>
                      <ChannelPicker
                        label={text(field.label)}
                        class="sm:w-72"
                        value={(valueOf(field) as string | null | undefined) ?? undefined}
                        onChange={(value) => applyNow(field.key, value ?? null)}
                      />
                    </Match>
                    <Match when={field.type === "member" || field.type === "project"}>
                      <Combobox
                        label={text(field.label)}
                        hideLabel
                        class="sm:w-72"
                        value={valueOf(field) as string | undefined}
                        options={
                          field.type === "member"
                            ? ((members.isPending ? undefined : members.data) ?? []).map(
                                (member) => ({
                                  value: member.userId,
                                  label: member.displayName,
                                }),
                              )
                            : ((projects.isPending ? undefined : projects.data) ?? [])
                                .filter((project) => project.name !== null)
                                .map((project) => ({ value: project.id, label: project.name! }))
                        }
                        onChange={(value) => applyNow(field.key, value)}
                      />
                    </Match>
                  </Choose>
                </SettingsRow>
              )
            }}
          </For>
        </SettingsSection>
      </form>
    </Show>
  )
}
