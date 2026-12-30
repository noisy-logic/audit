import type { NotificationChannel, NotificationSettings } from "@audit/domain/notifications/schema"
import { Button } from "@audit/kit/button"
import { Switch } from "@audit/kit/choice"
import { TimeField } from "@audit/kit/date"
import { FieldError } from "@audit/kit/field"
import { SettingsRow, SettingsSection } from "@audit/kit/settings"
import { Skeleton } from "@audit/kit/skeleton"
import { callApi } from "@audit/web-core/api"
import { enabledComponentsQuery } from "@audit/web-core/extensions/enabled"
import { localized } from "@audit/web-core/extensions/text"
import { i18n } from "@audit/web-core/i18n"
import { pushStateOf, subscribeToPush, unsubscribeFromPush } from "@audit/web-core/push"
import { keys, notificationSettingsQuery } from "@audit/web-core/queries"
import { toast } from "@audit/web-core/toast"
import { t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import { createMemo, createSignal, For, Match, Show, Switch as Choose } from "solid-js"
import { applyChange, LoadFailed, SettingsScreen, usePending } from "./frame.tsx"

/** Core's kinds a person can turn off, in the order they matter most. */
const coreKinds = (): ReadonlyArray<{ kind: string; label: string }> => [
  { kind: "mention", label: t`Mentions` },
  { kind: "task_assigned", label: t`Assigned to you` },
  { kind: "task_unassigned", label: t`Unassigned from you` },
  { kind: "task_due_soon", label: t`Task due soon` },
  { kind: "task_overdue", label: t`Task overdue` },
  { kind: "task_changed", label: t`Changes to your tasks` },
  { kind: "comment_added", label: t`Comments on your tasks` },
  { kind: "direct_message", label: t`Direct messages` },
  { kind: "thread_reply", label: t`Replies in threads` },
  { kind: "doc_review_due", label: t`Doc review due` },
  { kind: "invite_accepted", label: t`Invites accepted` },
]

const CHANNELS: ReadonlyArray<Exclude<NotificationChannel, "in_app">> = ["push", "email"]

const enabledFor = (settings: NotificationSettings, kind: string, channel: NotificationChannel) =>
  settings.prefs.find((pref) => pref.kind === kind && pref.channel === channel)?.enabled ?? true

/**
 * Notifications: each kind, core's and the components', by push and by mail; quiet hours; push on
 * this device. In-app notifications are always on, so the inbox never misses anything.
 */
export const NotificationsPage = () => {
  const queryClient = useQueryClient()
  const settings = useQuery(() => notificationSettingsQuery)
  const components = useQuery(() => enabledComponentsQuery)
  const refresh = () => queryClient.invalidateQueries({ queryKey: keys.notificationSettings })

  const componentKinds = createMemo(() =>
    (components.data ?? []).flatMap((component) =>
      (component.contributes.notifications ?? []).map((entry) => ({
        kind: entry.bare === true ? entry.kind : `${component.id}:${entry.kind}`,
        label: `${component.name} · ${localized(entry.title, i18n.locale)}`,
      })),
    ),
  )

  const setPref = (kind: string, channel: NotificationChannel, enabled: boolean) =>
    void applyChange(
      () =>
        callApi((api) =>
          api.notifications.updatePref({ payload: { kind, channel, enabled } }),
        ).then(refresh),
      enabled ? t`Turned on` : t`Turned off`,
    )

  const channelLabel = (channel: NotificationChannel) => (channel === "push" ? t`Push` : t`Email`)

  const KindRows = (props: {
    data: NotificationSettings
    kinds: ReadonlyArray<{ kind: string; label: string }>
  }) => (
    <For each={props.kinds}>
      {(entry) => (
        <SettingsRow label={<span dir="auto">{entry.label}</span>}>
          <div class="flex items-center gap-6">
            <For each={CHANNELS}>
              {(channel) => (
                <Switch
                  label={channelLabel(channel)}
                  class="min-h-11 sm:min-h-0"
                  // Without email on the server an email switch is off, not on and greyed: nothing
                  // would be sent. The choice is kept for when email is set up.
                  checked={
                    (channel !== "email" || props.data.emailEnabled) &&
                    enabledFor(props.data, entry.kind, channel)
                  }
                  disabled={channel === "email" && !props.data.emailEnabled}
                  onChange={(on) => setPref(entry.kind, channel, on)}
                />
              )}
            </For>
          </div>
        </SettingsRow>
      )}
    </For>
  )

  return (
    <SettingsScreen
      title={t`Notifications`}
      description={t`Choose what you hear about and where it reaches you.`}
    >
      <Show
        when={!settings.isError}
        fallback={<LoadFailed onRetry={() => void settings.refetch()} />}
      >
        <Show when={settings.data} fallback={<Skeleton class="h-64 w-full rounded-lg" />}>
          {(data) => (
            <>
              <SettingsSection
                title={t`What reaches you`}
                description={
                  <>
                    {data().emailEnabled
                      ? t`In-app notifications are always on. Choose which also come by push or by email.`
                      : t`In-app notifications are always on. Email is not set up on this server.`}
                    {/* Push chosen here reaches only devices where it is turned on. */}
                    <Show when={!data().pushSubscribed}>
                      {" "}
                      {t`Push reaches only devices where you turn it on, below.`}
                    </Show>
                  </>
                }
              >
                <KindRows data={data()} kinds={coreKinds()} />
              </SettingsSection>
              <Show when={componentKinds().length > 0}>
                <SettingsSection
                  title={t`From components`}
                  description={t`Notifications the workspace's components send.`}
                >
                  <KindRows data={data()} kinds={componentKinds()} />
                </SettingsSection>
              </Show>
              <QuietHours data={data()} onSaved={refresh} />
              <PushOnDevice data={data()} onChanged={refresh} />
            </>
          )}
        </Show>
      </Show>
    </SettingsScreen>
  )
}

/** The window a switch turned on offers until the person picks their own: the night. */
const NIGHT = { start: "22:00", end: "07:00" }

const QuietHours = (props: { data: NotificationSettings; onSaved: () => Promise<unknown> }) => {
  const [typedOn, setOn] = createSignal<boolean>()
  const [start, setStart] = createSignal<string | undefined>()
  const [end, setEnd] = createSignal<string | undefined>()
  const [error, setError] = createSignal<string>()
  const [pending, run] = usePending()
  // Off is no window at all: empty fields that look set (a placeholder) would read as one.
  const on = () => typedOn() ?? props.data.quietStart !== null
  const value = (typed: string | undefined, saved: string | null, night: string) =>
    typed ?? saved ?? night

  const save = async (event: SubmitEvent) => {
    event.preventDefault()
    const quietStart = on() ? value(start(), props.data.quietStart, NIGHT.start) || null : null
    const quietEnd = on() ? value(end(), props.data.quietEnd, NIGHT.end) || null : null
    if ((quietStart === null) !== (quietEnd === null)) {
      setError(t`Set both a start and an end time.`)
      return
    }
    setError(undefined)
    await run(() =>
      applyChange(
        () =>
          callApi((api) =>
            api.notifications.updateQuietHours({ payload: { quietStart, quietEnd } }),
          ).then(props.onSaved),
        quietStart === null ? t`Quiet hours turned off` : t`Quiet hours saved`,
      ),
    )
  }

  return (
    <form onSubmit={(event) => void save(event)}>
      <SettingsSection
        title={t`Quiet hours`}
        description={t`No push or email in this window, in your time zone (${props.data.timezone}). The inbox still collects everything.`}
        footer={
          <>
            <Show when={error()}>
              <FieldError>{error()}</FieldError>
            </Show>
            <Show when={on() || props.data.quietStart !== null}>
              <Button type="submit" variant="primary" loading={pending()}>
                {t`Save quiet hours`}
              </Button>
            </Show>
          </>
        }
      >
        <SettingsRow label={t`Pause push and email for a part of the day`}>
          <Switch
            label={t`Pause push and email for a part of the day`}
            hideLabel
            checked={on()}
            onChange={(checked) => {
              setError(undefined)
              setOn(checked)
            }}
          />
        </SettingsRow>
        <Show when={on()}>
          <div class="flex flex-wrap gap-x-6 gap-y-3 px-4 py-3">
            <TimeField
              label={t`Start`}
              value={value(start(), props.data.quietStart, NIGHT.start)}
              onChange={setStart}
            />
            <TimeField
              label={t`End`}
              value={value(end(), props.data.quietEnd, NIGHT.end)}
              onChange={setEnd}
            />
          </div>
        </Show>
      </SettingsSection>
    </form>
  )
}

const PushOnDevice = (props: { data: NotificationSettings; onChanged: () => Promise<unknown> }) => {
  const [pending, run] = usePending()
  const state = () => pushStateOf(props.data.pushPublicKey)

  const turnOn = (key: string) =>
    run(async () => {
      try {
        await subscribeToPush(key)
        await props.onChanged()
        toast({ title: t`Push notifications are on for this device.`, tone: "success" })
      } catch {
        toast({ title: t`Could not turn on push notifications. Try again.`, tone: "error" })
      }
    })

  const turnOff = () =>
    run(async () => {
      try {
        await unsubscribeFromPush()
        await props.onChanged()
        toast({ title: t`Push notifications are off for this device.`, tone: "success" })
      } catch {
        toast({ title: t`Could not turn off push notifications. Try again.`, tone: "error" })
      }
    })

  return (
    <SettingsSection
      title={t`Push on this device`}
      description={t`Push reaches this browser even when the app is closed.`}
    >
      <SettingsRow
        label={props.data.pushSubscribed ? t`On for this device` : t`Off for this device`}
        description={
          <Choose>
            <Match when={state() === "unsupported"}>
              {t`This browser does not support push notifications.`}
            </Match>
            <Match when={state() === "denied"}>
              {t`Notifications are blocked for this site. Allow them in your browser's site settings.`}
            </Match>
            <Match when={state() === "unconfigured"}>
              {t`Push notifications are not configured on this server.`}
            </Match>
          </Choose>
        }
      >
        <Show
          when={props.data.pushSubscribed}
          fallback={
            <Button
              disabled={state() !== "ready"}
              loading={pending()}
              onClick={() => {
                const key = props.data.pushPublicKey
                if (key !== null) void turnOn(key)
              }}
            >
              {t`Turn on push on this device`}
            </Button>
          }
        >
          <Button loading={pending()} onClick={() => void turnOff()}>
            {t`Turn off push on this device`}
          </Button>
        </Show>
      </SettingsRow>
    </SettingsSection>
  )
}
