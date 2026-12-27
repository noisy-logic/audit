/**
 * Texts a component wrote about an outside thing store its key, never what it is called: a
 * notification's title and body, and the reason a component gave for a change in an item's
 * history. The name is filled in for each reader when they are shown it, from what that reader
 * may see of the thing now, or a neutral text when they may not.
 */
import { ChangeReason, LINK_PLACEHOLDER } from "@audit/domain/components/links"
import type { UserId } from "@audit/domain/ids"
import { translate } from "@audit/i18n/server"
import { Effect, Schema } from "effect"
import { LinkDirectory } from "../components/links.ts"
import { recipientLocale } from "./locale.ts"

/** What `userId`, reading in `locale`, sees each of `keys` called. */
const linkNames = (userId: UserId, locale: string, keys: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const views = yield* (yield* LinkDirectory).resolve(userId, keys, { locale })
    const hidden = translate(locale, { id: "notify.hiddenLink" })
    return (key: string) => {
      const view = views.get(key)
      return view?.state === "visible" ? view.card.title : hidden
    }
  })

/** `payloads` with `{link}` in their title and body as `userId` may see each one's key. */
export const withLinkTitles = <P extends Readonly<Record<string, unknown>>>(
  userId: UserId,
  payloads: ReadonlyArray<P>,
) =>
  Effect.gen(function* () {
    const keys = payloads.flatMap((payload) =>
      typeof payload.link === "string" ? [payload.link] : [],
    )
    if (keys.length === 0) return payloads
    const nameOf = yield* linkNames(userId, yield* recipientLocale(userId), keys)
    return payloads.map((payload): P => {
      if (typeof payload.link !== "string") return payload
      const name = nameOf(payload.link)
      const fill = (text: unknown) =>
        typeof text === "string" ? text.replaceAll(LINK_PLACEHOLDER, name) : text
      return { ...payload, title: fill(payload.title), body: fill(payload.body) }
    })
  })

const isReason = Schema.is(ChangeReason)

/**
 * The reasons stored with changes (`details.reason`), each as `userId` reads it: in their
 * language, `{link}` named as they may see it. `null` where a change has no reason.
 */
export const readReasons = (userId: UserId, stored: ReadonlyArray<unknown>) =>
  Effect.gen(function* () {
    const reasons = stored.map((reason) => (isReason(reason) ? reason : null))
    if (reasons.every((reason) => reason === null)) return reasons.map(() => null)
    const locale = yield* recipientLocale(userId)
    const nameOf = yield* linkNames(
      userId,
      locale,
      reasons.flatMap((reason) => (reason?.link === undefined ? [] : [reason.link])),
    )
    return reasons.map((reason) => {
      if (reason === null) return null
      const text =
        typeof reason.text === "string" ? reason.text : (reason.text[locale] ?? reason.text.en!)
      return reason.link === undefined
        ? text
        : text.replaceAll(LINK_PLACEHOLDER, nameOf(reason.link))
    })
  })
