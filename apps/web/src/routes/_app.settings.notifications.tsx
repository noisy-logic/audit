import { t as tMacro } from "@lingui/core/macro"
import { Trans, useLingui } from "@lingui/react/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { createFileRoute, Link } from "@tanstack/react-router"
import { useState, type FormEvent } from "react"
import type { NotificationChannel, NotificationSettings } from "@audit/domain/notifications/schema"
import { Button } from "@audit/ui/button.tsx"
import { Checkbox } from "@audit/ui/checkbox.tsx"
import { Label } from "@audit/ui/label.tsx"
import { TimeField } from "@audit/ui/time-field.tsx"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@audit/ui/table.tsx"
import { BellOff, BellRing } from "lucide-react"
import { ErrorMessage, LoadingRows, PageHeader, SettingsCard } from "../components/feedback.tsx"
import { fieldWidth } from "../components/form.tsx"
import { NOTIFICATION_KINDS, useKindText } from "../components/inbox/kind.tsx"
import { SaveActions, SaveStatus, useDraft } from "../components/settings/parts.tsx"
import { callApi } from "@audit/web-core/api"
import { keys, notificationSettingsQuery } from "@audit/web-core/queries"
import { urlBase64ToBytes } from "@audit/web-core/push"

export const Route = createFileRoute("/_app/settings/notifications")({
  staticData: { crumb: () => ({ label: tMacro`Notifications` }) },
  component: NotificationSettingsPage,
})

function NotificationSettingsPage() {
  const { t } = useLingui()
  const settings = useQuery(notificationSettingsQuery)

  return (
    <>
      <PageHeader
        title={t`Notifications`}
        description={t`Choose what you hear about and where it reaches you.`}
      />
      {settings.isPending ? (
        <LoadingRows rows={8} />
      ) : settings.isError ? (
        <ErrorMessage error={settings.error} onRetry={() => void settings.refetch()} />
      ) : (
        <div className="space-y-6">
          <DeliveryCard settings={settings.data} />
          <QuietHoursCard settings={settings.data} />
          <PushCard settings={settings.data} />
          <p className="text-sm text-fg-muted">
            <Trans>
              Who can read your messages is explained under{" "}
              <Link to="/settings/privacy" className="text-link underline">
                privacy
              </Link>
              .
            </Trans>
          </p>
        </div>
      )}
    </>
  )
}

/** The channels a person can switch; in-app is always on. */
const SWITCHABLE = ["push", "email"] as const
type Switchable = (typeof SWITCHABLE)[number]

/** Explicit prefs win; pairs without a row are enabled (server default). */
function prefEnabled(settings: NotificationSettings, kind: string, channel: NotificationChannel) {
  return (
    settings.prefs.find((pref) => pref.kind === kind && pref.channel === channel)?.enabled ?? true
  )
}

type Grid = Readonly<Record<string, boolean>>

const cell = (kind: string, channel: Switchable) => `${kind}:${channel}`

function DeliveryCard({ settings }: { readonly settings: NotificationSettings }) {
  const { t } = useLingui()
  const kindText = useKindText()
  const queryClient = useQueryClient()
  const server: Grid = Object.fromEntries(
    NOTIFICATION_KINDS.flatMap((kind) =>
      SWITCHABLE.map((channel) => [cell(kind, channel), prefEnabled(settings, kind, channel)]),
    ),
  )
  const draft = useDraft(server)

  // One request per changed box; the API takes a single preference at a time.
  const save = useMutation({
    mutationFn: async (next: Grid) => {
      for (const kind of NOTIFICATION_KINDS) {
        for (const channel of SWITCHABLE) {
          const key = cell(kind, channel)
          const enabled = next[key] === true
          if (enabled === server[key]) continue
          await callApi((api) =>
            api.notifications.updatePref({ payload: { kind, channel, enabled } }),
          )
        }
      }
    },
    onSuccess: async (_, sent) => {
      draft.saved(sent)
      await queryClient.invalidateQueries({ queryKey: keys.notificationSettings })
    },
    onError: () => queryClient.invalidateQueries({ queryKey: keys.notificationSettings }),
  })

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    save.mutate(draft.value)
  }

  const channels: ReadonlyArray<{ readonly id: NotificationChannel; readonly label: string }> = [
    { id: "in_app", label: t`In app` },
    { id: "push", label: t`Push` },
    // Without mail delivery the column would be boxes nobody can tick; the note says why.
    ...(settings.emailEnabled ? [{ id: "email" as const, label: t`Email` }] : []),
  ]

  return (
    <SettingsCard
      title={t`Delivery`}
      description={t`Pick where each kind of notification reaches you. In-app notifications are always on, so nothing is missed.`}
      onSubmit={onSubmit}
      footerNote={<SaveStatus dirty={draft.dirty} saved={save.isSuccess} failed={save.isError} />}
      footer={<SaveActions dirty={draft.dirty} pending={save.isPending} onDiscard={draft.reset} />}
      stacked
    >
      {!settings.emailEnabled && (
        <p className="rounded-md bg-recessed p-3 text-fg-muted">
          <Trans>
            Email notifications are unavailable because this server has no mail delivery configured.
          </Trans>
        </p>
      )}
      <div className="overflow-hidden rounded-md border border-hairline">
        <Table aria-label={t`Delivery`}>
          <TableHeader>
            <TableRow>
              <TableHead className="w-full">
                <Trans>Notification</Trans>
              </TableHead>
              {channels.map((channel) => (
                <TableHead key={channel.id} className="text-center">
                  {channel.label}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {NOTIFICATION_KINDS.map((kind) => (
              <TableRow key={kind}>
                <TableCell className="whitespace-normal">{kindText(kind)}</TableCell>
                {channels.map((channel) => {
                  const label = t`${kindText(kind)}: ${channel.label}`
                  const fixed = channel.id === "in_app"
                  const disabled = fixed || save.isPending
                  const checked =
                    channel.id === "in_app" ? true : draft.value[cell(kind, channel.id)] === true
                  return (
                    <TableCell key={channel.id} className="py-0 text-center">
                      <label
                        htmlFor={`notify-${kind}-${channel.id}`}
                        className={`mx-auto flex size-11 items-center justify-center md:size-9 ${disabled ? "" : "cursor-pointer"}`}
                      >
                        <Checkbox
                          id={`notify-${kind}-${channel.id}`}
                          aria-label={label}
                          checked={checked}
                          disabled={disabled}
                          onCheckedChange={(enabled) => {
                            if (channel.id !== "in_app") {
                              draft.set({ [cell(kind, channel.id)]: enabled === true })
                            }
                          }}
                        />
                      </label>
                    </TableCell>
                  )
                })}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {save.error !== null && <ErrorMessage error={save.error} />}
    </SettingsCard>
  )
}

function QuietHoursCard({ settings }: { readonly settings: NotificationSettings }) {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const draft = useDraft({ start: settings.quietStart ?? "", end: settings.quietEnd ?? "" })
  const [checked, setChecked] = useState(false)
  // Both times or neither: a lone start or end would leave the window undefined.
  const half = (draft.value.start === "") !== (draft.value.end === "")

  const save = useMutation({
    mutationFn: (input: { readonly start: string; readonly end: string }) =>
      callApi((api) =>
        api.notifications.updateQuietHours({
          payload: {
            quietStart: input.start === "" ? null : input.start,
            quietEnd: input.end === "" ? null : input.end,
          },
        }),
      ),
    onSuccess: async (_, sent) => {
      draft.saved(sent)
      await queryClient.invalidateQueries({ queryKey: keys.notificationSettings })
    },
  })

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setChecked(true)
    if (half) return
    save.mutate(draft.value)
  }
  const problem = checked && half ? t`Set both a start and an end time, or clear both.` : undefined

  return (
    <SettingsCard
      title={t`Quiet hours`}
      description={t`Push and email are held during these hours. Times use your time zone: ${settings.timezone}.`}
      onSubmit={onSubmit}
      footerNote={<SaveStatus dirty={draft.dirty} saved={save.isSuccess} failed={save.isError} />}
      footer={
        <>
          {(draft.value.start !== "" || draft.value.end !== "") && (
            <Button
              type="button"
              variant="ghost"
              disabled={save.isPending}
              onClick={() => draft.set({ start: "", end: "" })}
            >
              <Trans>Clear times</Trans>
            </Button>
          )}
          <SaveActions dirty={draft.dirty} pending={save.isPending} onDiscard={draft.reset} />
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {(
          [
            { key: "start", id: "quietStart", label: t`Start` },
            { key: "end", id: "quietEnd", label: t`End` },
          ] as const
        ).map(({ key, id, label }) => {
          const error = problem !== undefined && draft.value[key] === "" ? problem : undefined
          return (
            <div key={key} className="space-y-2">
              <Label htmlFor={id}>{label}</Label>
              <TimeField
                id={id}
                className={fieldWidth.xs}
                value={draft.value[key]}
                aria-invalid={error !== undefined || undefined}
                aria-describedby={error === undefined ? undefined : `${id}-error`}
                onValueChange={(value) =>
                  draft.set(key === "start" ? { start: value } : { end: value })
                }
              />
              {error !== undefined && (
                <p id={`${id}-error`} className="text-sm text-danger">
                  {error}
                </p>
              )}
            </div>
          )
        })}
      </div>
      {save.error !== null && <ErrorMessage error={save.error} />}
    </SettingsCard>
  )
}

type PushState = "unsupported" | "denied" | "unconfigured" | "ready"

function pushStateOf(settings: NotificationSettings): PushState {
  const supported =
    "serviceWorker" in navigator && "PushManager" in window && "Notification" in window
  if (!supported) return "unsupported"
  if (Notification.permission === "denied") return "denied"
  if (settings.pushPublicKey === null) return "unconfigured"
  return "ready"
}

function PushCard({ settings }: { readonly settings: NotificationSettings }) {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const state = pushStateOf(settings)
  const [error, setError] = useState<string | null>(null)

  const refresh = () => queryClient.invalidateQueries({ queryKey: keys.notificationSettings })

  const subscribe = useMutation({
    mutationFn: async (publicKey: string) => {
      const permission = await Notification.requestPermission()
      if (permission !== "granted") throw new Error("permission")
      const registration = await navigator.serviceWorker.ready
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToBytes(publicKey),
      })
      const { endpoint, keys: pushKeys } = subscription.toJSON()
      const p256dh = pushKeys?.p256dh
      const auth = pushKeys?.auth
      if (endpoint === undefined || p256dh === undefined || auth === undefined) {
        throw new Error("subscription")
      }
      await callApi((api) =>
        api.notifications.subscribePush({ payload: { endpoint, p256dh, auth } }),
      )
    },
    onSuccess: () => {
      setError(null)
      return refresh()
    },
    onError: (caught) => {
      setError(
        caught instanceof Error && caught.message === "permission"
          ? t`Notifications are blocked for this site. Allow them in your browser settings.`
          : t`Could not turn on push notifications. Try again.`,
      )
    },
  })

  const unsubscribe = useMutation({
    mutationFn: async () => {
      const registration = await navigator.serviceWorker.ready
      const subscription = await registration.pushManager.getSubscription()
      if (subscription === null) return
      const endpoint = subscription.endpoint
      await callApi((api) => api.notifications.unsubscribePush({ payload: { endpoint } }))
      await subscription.unsubscribe()
    },
    onSuccess: () => {
      setError(null)
      return refresh()
    },
    onError: () => setError(t`Could not turn off push notifications. Try again.`),
  })

  const busy = subscribe.isPending || unsubscribe.isPending

  const message: Record<Exclude<PushState, "ready">, string> = {
    unsupported: t`This browser does not support push notifications.`,
    denied: t`Notifications are blocked for this site. Allow them in your browser settings.`,
    unconfigured: t`Push notifications are not configured on this server.`,
  }

  return (
    <SettingsCard
      title={t`Push on this device`}
      description={t`Notifications from this browser, even when the app is closed.`}
      footer={
        state !== "ready" ? undefined : settings.pushSubscribed ? (
          <Button variant="outline" disabled={busy} onClick={() => unsubscribe.mutate()}>
            <Trans>Turn off push on this device</Trans>
          </Button>
        ) : (
          <Button
            disabled={busy}
            onClick={() => {
              if (settings.pushPublicKey !== null) subscribe.mutate(settings.pushPublicKey)
            }}
          >
            <Trans>Turn on push on this device</Trans>
          </Button>
        )
      }
    >
      <p className="flex items-center gap-2 font-medium">
        {settings.pushSubscribed ? (
          <BellRing aria-hidden="true" className="size-4 text-success" />
        ) : (
          <BellOff aria-hidden="true" className="size-4 text-fg-muted" />
        )}
        {settings.pushSubscribed
          ? t`Push notifications are on for this device.`
          : t`Push notifications are off for this device.`}
      </p>
      {state !== "ready" && <p className="text-fg-muted">{message[state]}</p>}
      {error !== null && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </SettingsCard>
  )
}
