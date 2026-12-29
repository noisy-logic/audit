/**
 * The calendar's settings: for a person (the feed, task due dates) and for a project (its
 * calendars).
 */
import type { SettingsPanelProps } from "@audit/component-sdk/web"
import { solid } from "@audit/component-sdk/web/solid"
import { Button } from "@audit/kit/button"
import { Switch as Toggle } from "@audit/kit/choice"
import { Input } from "@audit/kit/field"
import { SettingsRow, SettingsSection } from "@audit/kit/settings"
import { createSignal, For, onCleanup, Show } from "solid-js"
import { calendarWrites } from "./actions.ts"
import { fetchFeed, keys } from "./api.ts"
import { CalendarScope, createQuery, useCalendar } from "./app.tsx"
import { calendarPrefs, setShowTasks } from "./prefs.ts"
import { CalendarForm } from "./calendar-form.tsx"
import { calendarName } from "./names.ts"

/** The person's feed address: made, shown once, made again or turned off. */
const Feed = () => {
  const { context, host, t } = useCalendar()
  const feed = createQuery(context, () => ({
    queryKey: keys.feed,
    queryFn: () => fetchFeed(host),
  }))
  const [url, setUrl] = createSignal<string | null>(null)
  const writes = calendarWrites({ host, client: context.queryClient, t })
  const refresh = () => void context.queryClient.invalidateQueries({ queryKey: keys.feed })
  const make = async () => {
    if (feed().data?.enabled === true) {
      const sure = await context.confirm({
        title: t("regenerateFeedTitle"),
        description: t("regenerateFeedDescription"),
        confirmLabel: t("regenerate"),
      })
      if (!sure) return
    }
    writes.regenerateFeed((made) => {
      setUrl(made)
      refresh()
    })
  }
  const off = async () => {
    const sure = await context.confirm({
      title: t("turnOffFeedTitle"),
      description: t("turnOffFeedDescription"),
      confirmLabel: t("turnOff"),
      danger: true,
    })
    if (sure)
      writes.disableFeed(() => {
        setUrl(null)
        refresh()
      })
  }
  return (
    <SettingsSection title={t("feed")} description={t("feedDescription")}>
      <SettingsRow
        label={t("feedAddress")}
        description={feed().data?.enabled === true ? t("feedOn") : t("feedOff")}
        stacked
      >
        <div class="cal-feed">
          <Show when={url()}>
            {(address) => (
              <div class="cal-feed-url">
                <Input
                  value={address()}
                  readOnly
                  aria-label={t("feedAddress")}
                  onFocus={(event) => event.currentTarget.select()}
                />
                <Button
                  onClick={() =>
                    void host.copy(address()).then(() => host.toast.success(t("linkCopied")))
                  }
                >
                  {t("copy")}
                </Button>
              </div>
            )}
          </Show>
          <div class="cal-feed-actions">
            <Button onClick={() => void make()}>
              {feed().data?.enabled === true ? t("regenerateFeed") : t("makeFeed")}
            </Button>
            <Show when={feed().data?.enabled === true}>
              <Button variant="secondary-destructive" onClick={() => void off()}>
                {t("turnOffFeed")}
              </Button>
            </Show>
          </div>
        </div>
      </SettingsRow>
    </SettingsSection>
  )
}

const PersonSettings = () => {
  const { t } = useCalendar()
  const [tasks, setTasks] = createSignal(calendarPrefs.get().showTasks)
  onCleanup(calendarPrefs.subscribe(() => setTasks(calendarPrefs.get().showTasks)))
  return (
    <div class="cal-settings">
      <SettingsSection title={t("calendar")}>
        <SettingsRow label={t("showTasks")} description={t("showTasksDescription")}>
          <Toggle label={t("showTasks")} hideLabel checked={tasks()} onChange={setShowTasks} />
        </SettingsRow>
      </SettingsSection>
      <Feed />
    </div>
  )
}

/** A project's calendars: their name and colour, for whoever manages them. */
const ProjectSettings = (props: { readonly projectId: string }) => {
  const app = useCalendar()
  const { t } = app
  const [done, setDone] = createSignal(0)
  const mine = () =>
    (app.calendars() ?? []).filter((calendar) => calendar.projectId === props.projectId)
  return (
    <div class="cal-settings cal-project-settings">
      <For each={mine()}>
        {(calendar) => (
          <SettingsSection
            title={t("calendarNamed", {
              name: calendarName(calendar, app.calendars() ?? [], t),
            })}
            description={calendar.access.manage ? t("calendarCardDescription") : t("readOnly")}
          >
            <Show when={calendar.access.manage}>
              <Show when={done() >= 0} keyed>
                <CalendarForm calendar={calendar} onDone={() => setDone((value) => value + 1)} />
              </Show>
            </Show>
          </SettingsSection>
        )}
      </For>
    </div>
  )
}

const Settings = (props: SettingsPanelProps) => (
  <CalendarScope>
    <Show
      when={props.scope === "project" && props.projectId !== null}
      fallback={<PersonSettings />}
    >
      <ProjectSettings projectId={props.projectId ?? ""} />
    </Show>
  </CalendarScope>
)

export default solid(Settings)
