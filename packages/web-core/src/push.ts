/**
 * Push notifications on this device: whether the browser can take them, asking the person's
 * permission, and the subscription the server sends to.
 */
import { callApi } from "./api.ts"

/** Decodes a VAPID public key (base64url, as the server sends it) for `pushManager.subscribe`. */
export const urlBase64ToBytes = (value: string): Uint8Array<ArrayBuffer> => {
  const padded = value
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(Math.ceil(value.length / 4) * 4, "=")
  const raw = atob(padded)
  const bytes = new Uint8Array(new ArrayBuffer(raw.length))
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index)
  return bytes
}

export type PushState = "unsupported" | "denied" | "unconfigured" | "ready"

/** Whether push can be turned on here; `publicKey` is the server's, `null` when it has none. */
export const pushStateOf = (publicKey: string | null): PushState => {
  const supported =
    "serviceWorker" in navigator && "PushManager" in window && "Notification" in window
  if (!supported) return "unsupported"
  if (Notification.permission === "denied") return "denied"
  if (publicKey === null) return "unconfigured"
  return "ready"
}

/** The person refused (or had blocked) notifications for the site. */
export class PushPermissionRefused extends Error {
  override readonly name = "PushPermissionRefused"
}

/**
 * Asks for permission, subscribes this browser and registers the subscription with the server.
 * Rejects with `PushPermissionRefused` when the person does not allow notifications.
 */
export const subscribeToPush = async (publicKey: string): Promise<void> => {
  const permission = await Notification.requestPermission()
  if (permission !== "granted") throw new PushPermissionRefused()
  const registration = await navigator.serviceWorker.ready
  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToBytes(publicKey),
  })
  const { endpoint, keys } = subscription.toJSON()
  const p256dh = keys?.p256dh
  const auth = keys?.auth
  if (endpoint === undefined || p256dh === undefined || auth === undefined) {
    throw new Error("The browser gave an incomplete push subscription.")
  }
  await callApi((api) => api.notifications.subscribePush({ payload: { endpoint, p256dh, auth } }))
}

/** Unregisters this browser's subscription with the server, then ends it. */
export const unsubscribeFromPush = async (): Promise<void> => {
  const registration = await navigator.serviceWorker.ready
  const subscription = await registration.pushManager.getSubscription()
  if (subscription === null) return
  const endpoint = subscription.endpoint
  await callApi((api) => api.notifications.unsubscribePush({ payload: { endpoint } }))
  await subscription.unsubscribe()
}

/**
 * Stops push notifications to this browser when the person signs out: the next person to use it
 * must not see the previous one's messages in notifications. Never fails, so signing out goes
 * ahead.
 */
export const leavePush = async (): Promise<void> => {
  if (!("serviceWorker" in navigator)) return
  const registration = await navigator.serviceWorker.getRegistration().catch(() => undefined)
  const subscription = await registration?.pushManager.getSubscription().catch(() => null)
  if (subscription === null || subscription === undefined) return
  try {
    const endpoint = subscription.endpoint
    await callApi((api) => api.notifications.unsubscribePush({ payload: { endpoint } }))
  } catch {
    // The server drops the endpoint once the push service reports it gone.
  } finally {
    await subscription.unsubscribe().catch(() => false)
  }
}
