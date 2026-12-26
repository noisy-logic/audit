/**
 * A component notification about an outside thing stores its key, never what it is called: the
 * title is filled in for each recipient when the notification is shown or sent, from what that
 * recipient may see of it now, or a neutral text when they may not.
 */
import type { UserId } from "@audit/domain/ids"
import { translate } from "@audit/i18n/server"
import { Effect } from "effect"
import { LinkDirectory } from "../components/links.ts"
import { recipientLocale } from "./locale.ts"

/** Where a component's title or body names the outside thing. */
export const LINK_PLACEHOLDER = "{link}"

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
    const locale = yield* recipientLocale(userId)
    const views = yield* (yield* LinkDirectory).resolve(userId, keys, { locale })
    const hidden = translate(locale, { id: "notify.hiddenLink" })
    return payloads.map((payload): P => {
      if (typeof payload.link !== "string") return payload
      const view = views.get(payload.link)
      const name = view?.state === "visible" ? view.card.title : hidden
      const fill = (text: unknown) =>
        typeof text === "string" ? text.replaceAll(LINK_PLACEHOLDER, name) : text
      return { ...payload, title: fill(payload.title), body: fill(payload.body) }
    })
  })
