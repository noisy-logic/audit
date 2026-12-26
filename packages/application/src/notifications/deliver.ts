/**
 * Out-of-app delivery for one notification and one channel. Runs as the system actor and re-checks
 * permission and preferences at send time, so a revoked role or a turned-off channel never leaks
 * or sends late content.
 */
import { CurrentActor } from "@audit/domain/actor"
import { CoreNotificationKind } from "@audit/domain/notifications/schema"
import type { NotificationId } from "@audit/domain/ids"
import { translate } from "@audit/i18n/server"
import { Effect, Schema } from "effect"
import { Authz } from "../authz.ts"
import { ItemTypeStore } from "../items.ts"
import { channelEnabled, type NotificationChannel } from "./notify.ts"
import { Mailer } from "./mail.ts"
import { NotificationStore } from "./ports.ts"
import { PUSH_CONCURRENCY, PushTransport } from "./push.ts"
import { recipientLocale } from "./locale.ts"
import { withLinkTitles } from "./links.ts"
import { withTaskRefs } from "./refs.ts"

const isCoreNotificationKind = Schema.is(CoreNotificationKind)

/** Notification kinds with their own catalog message; anything else uses the generic text. */
const KNOWN_KINDS: Record<string, true> = {
  mention: true,
  task_assigned: true,
  task_unassigned: true,
  task_changed: true,
  comment_added: true,
  task_due_soon: true,
  task_overdue: true,
  doc_review_due: true,
  direct_message: true,
  thread_reply: true,
  invite_accepted: true,
  account_linked: true,
  identity_linked: true,
}

interface Rendered {
  readonly title: string
  readonly body: string
}

/**
 * Title and body of a notification in the recipient's locale; a task is named by the `ref`
 * `withTaskRefs` gave it, when the recipient may see its project.
 */
const render = (
  kind: string,
  payload: Readonly<Record<string, unknown>>,
  actor: string,
  locale: string | null,
): Rendered => {
  const item = [payload.ref, payload.title]
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .join(" ")
  const id = KNOWN_KINDS[kind] === true ? `notify.${kind}` : "notify.fallback"
  return {
    title: translate(locale, { id: "notify.fallback" }),
    body: translate(locale, { id }, { actor, title: item || "" }),
  }
}

/** A component writes its own text, and its page is the link. */
const componentMessage = (
  payload: Record<string, unknown>,
): Rendered & { readonly url: string } => {
  const text = (key: string) => (typeof payload[key] === "string" ? payload[key] : "")
  return {
    title: text("title"),
    body: text("body"),
    url: `/x/${text("componentId")}${text("path")}`,
  }
}

/** Sends one notification on one out-of-app channel. */
export const deliverNotification = (input: {
  readonly notificationId: string
  readonly channel: NotificationChannel
}) =>
  Effect.gen(function* () {
    const store = yield* NotificationStore
    const authz = yield* Authz
    const push = yield* PushTransport
    const mailer = yield* Mailer
    if (input.channel === "email" && !mailer.enabled) return
    const row = yield* store.findNotification(input.notificationId as NotificationId)
    if (!row || row.archivedAt !== null) return
    const userId = row.userId
    const entityId = row.entityId
    // As the recipient: they must still be an active member, and the entity live and readable.
    // A component notification has no entity: being a member is enough.
    const role = yield* authz.workspaceRole(userId)
    if (role === null) return
    const recipient = { _tag: "user", userId, role } as const
    if (entityId !== null) {
      const visible = yield* authz
        .can("entity.read", entityId)
        .pipe(Effect.provideService(CurrentActor, recipient))
      if (!visible) return
    }
    const enabled = yield* channelEnabled(userId, row.kind, input.channel)
    if (!enabled) return
    // A component's kind (`<component>:<kind>`, or a bare one it kept from a built-in feature)
    // goes quiet while its component is not enabled.
    const componentKind = !isCoreNotificationKind(row.kind)
    if (
      componentKind &&
      (yield* (yield* ItemTypeStore).findActiveNotificationKind(row.kind)) === undefined
    ) {
      return
    }
    const locale = yield* recipientLocale(userId)
    const account = yield* store.findAccount(userId)
    const actor = row.actorId ? ((yield* store.findAccount(row.actorId))?.name ?? "") : ""
    // `component` and a component's own kinds carry their text and page (a bare kind's rows from
    // before its feature became a component do not: they read as core's did).
    const component =
      row.kind === "component" || (componentKind && typeof row.payload.componentId === "string")
        ? componentMessage((yield* withLinkTitles(userId, [row.payload]))[0]!)
        : null
    const message =
      component ??
      render(
        row.kind,
        (yield* withTaskRefs([row.payload]).pipe(
          Effect.provideService(CurrentActor, recipient),
        ))[0]!,
        actor,
        locale,
      )
    if (input.channel === "push") {
      const subscriptions = yield* store.listPushSubscriptions(userId)
      const url = component?.url ?? "/inbox"
      const payload = JSON.stringify({ title: message.title, body: message.body, url })
      yield* Effect.forEach(
        subscriptions,
        (subscription) =>
          push
            .send(subscription, payload)
            .pipe(
              Effect.flatMap((outcome) =>
                outcome === "gone" ? store.deletePushSubscription(subscription.id) : Effect.void,
              ),
            ),
        { concurrency: PUSH_CONCURRENCY, discard: true },
      )
      return
    }
    if (!account) return
    const footer = translate(locale, { id: "email.footer" })
    yield* mailer
      .send({ to: account.email, subject: message.title, text: `${message.body}\n\n${footer}` })
      .pipe(Effect.orDie)
  })
