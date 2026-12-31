/** A calendar's name and colour: the form of New calendar, of a calendar's settings and of a project's. */
import { Button } from "@audit/kit/button"
import { Field, Input } from "@audit/kit/field"
import { Select } from "@audit/kit/select"
import { Check, Plus } from "lucide-solid"
import { For, Show } from "solid-js"
import { createStore } from "solid-js/store"
import type { CalendarListing } from "../types.ts"
import { refusal } from "./actions.ts"
import { calendarApi, keys } from "./api.ts"
import { createQuery, useCalendar } from "./app.tsx"

/** A CSS colour as `#rrggbb`, the form calendars keep. */
const hexOf = (css: string): string => {
  const canvas = document.createElement("canvas")
  canvas.width = canvas.height = 1
  const paint = canvas.getContext("2d")
  if (paint === null) return ""
  paint.fillStyle = css
  paint.fillRect(0, 0, 1, 1)
  const [r = 0, g = 0, b = 0] = paint.getImageData(0, 0, 1, 1).data
  return `#${[r, g, b].map((value) => value.toString(16).padStart(2, "0")).join("")}`
}

const PRESETS = ["blue", "violet", "green", "teal", "red", "amber"] as const

/**
 * A calendar's name and colour: a new one, or one the person manages. `instant` (a project's
 * settings, where changes apply at once): a colour picked and a name left are saved there and then,
 * without Save or Cancel.
 */
export const CalendarForm = (props: {
  readonly calendar: CalendarListing | null
  readonly projectId?: string | undefined
  readonly instant?: boolean
  readonly onDone?: () => void
}) => {
  const { context, host, t } = useCalendar()
  const swatches = PRESETS.map((name) => hexOf(context.token(`accent-preset-${name}`))).filter(
    (hex) => hex !== "",
  )
  const [state, setState] = createStore({
    name: props.calendar?.name ?? "",
    color: props.calendar?.color ?? swatches[0] ?? hexOf(context.token("accent")),
    teamId: "",
    error: "",
    busy: false,
  })
  const teams = createQuery(context, () => ({
    queryKey: [...keys.all, "invitable"] as const,
    queryFn: () =>
      host.fetch("/invitable").then((response) => response.json()) as Promise<
        ReadonlyArray<{ type: string; id: string; name: string; projectId: string | null }>
      >,
    enabled: props.calendar === null && props.projectId === undefined,
    staleTime: 60_000,
  }))
  // Team calendars need `teams.manage`, which owners and admins hold.
  const mayTeam = () =>
    props.calendar === null &&
    props.projectId === undefined &&
    (context.user?.role === "owner" || context.user?.role === "admin")
  const custom = () => !swatches.includes(state.color.toLowerCase())
  const pick = (hex: string) => {
    setState("color", hex)
    if (props.instant === true) void save()
  }
  const save = async () => {
    if (state.name.trim() === "") return setState("error", t("nameNeeded"))
    setState({ busy: true, error: "" })
    const api = calendarApi(host)
    try {
      if (props.calendar === null) {
        await api.createCalendar({
          name: state.name.trim(),
          color: state.color,
          ...(state.teamId === "" ? {} : { teamId: state.teamId }),
          ...(props.projectId === undefined ? {} : { projectId: props.projectId }),
        })
      } else {
        // An unchanged name is not sent: a project's calendar keeps following its project's name.
        await api.updateCalendar(props.calendar.id, {
          ...(state.name.trim() === props.calendar.name ? {} : { name: state.name.trim() }),
          color: state.color,
          version: props.calendar.version,
        })
      }
      await context.queryClient.invalidateQueries({ queryKey: keys.calendars })
      props.onDone?.()
    } catch (error) {
      setState("error", refusal(t, error))
    } finally {
      setState("busy", false)
    }
  }
  return (
    <form
      class="cal-form"
      id="calendar-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      <Field label={t("name")} error={state.error === "" ? undefined : state.error}>
        <Input
          value={state.name}
          onInput={(event) => setState("name", event.currentTarget.value)}
          onChange={() => {
            if (props.instant === true && state.name.trim() !== props.calendar?.name) void save()
          }}
        />
      </Field>
      <fieldset class="cal-form-group">
        <legend class="cal-form-label">{t("color")}</legend>
        <div class="cal-swatches">
          <For each={swatches}>
            {(hex, index) => (
              <button
                type="button"
                class="cal-swatch-button"
                style={{ "--cal-color": hex }}
                aria-label={t("colorNumber", { number: index() + 1 })}
                aria-pressed={state.color.toLowerCase() === hex}
                onClick={() => pick(hex)}
              >
                <Show when={state.color.toLowerCase() === hex}>
                  <Check size={16} aria-hidden="true" />
                </Show>
              </button>
            )}
          </For>
          {/* Any other colour: a circle like the others, the browser's picker under it. */}
          <label
            class="cal-swatch-button cal-swatch-custom"
            style={{ "--cal-color": custom() ? state.color : "var(--control)" }}
            data-selected={custom() ? "" : undefined}
          >
            <span class="cal-sr">{t("customColor")}</span>
            <Show when={custom()} fallback={<Plus size={16} aria-hidden="true" />}>
              <Check size={16} aria-hidden="true" />
            </Show>
            <input
              type="color"
              value={state.color}
              onInput={(event) => setState("color", event.currentTarget.value)}
              onChange={(event) => pick(event.currentTarget.value)}
            />
          </label>
        </div>
      </fieldset>
      <Show when={mayTeam()}>
        <Select
          label={t("team")}
          value={state.teamId}
          options={[
            { value: "", label: t("justMe") },
            ...(teams().data ?? [])
              .filter((entry) => entry.type === "team" && entry.projectId === null)
              .map((team) => ({ value: team.id, label: team.name })),
          ]}
          onChange={(teamId) => setState("teamId", teamId)}
        />
      </Show>
      <Show when={props.instant !== true}>
        <div class="cal-form-actions">
          <Button onClick={() => props.onDone?.()}>{t("cancel")}</Button>
          <Button variant="primary" type="submit" loading={state.busy}>
            {props.calendar === null ? t("create") : t("save")}
          </Button>
        </div>
      </Show>
    </form>
  )
}
