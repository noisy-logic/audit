/**
 * What a signed-in person's tabs ask of links to outside things. A tab learns a key only from
 * something the person can read, so it may resolve only those keys: one written in a live source
 * they can see (a message, task, comment, doc or event). Any other key, whether written nowhere or
 * only where they cannot read, is answered `hidden` by the same path, without a provider being
 * asked, so the answer and its timing say nothing about it.
 *
 * Two ways in serve what the person writes before it is saved, and neither takes a key from the
 * browser: a preview takes the address itself and finds its key by the same match a save does,
 * so it reaches only what saving that text in a place of their own would; the picker's results
 * come from the provider's own search for that person, with their cards. Both spend the person's
 * provider budget like any other answer.
 */
import { CurrentActor } from "@audit/domain/actor"
import { HIDDEN_LINK, LINK_LIMITS, type LinkPreview } from "@audit/domain/components/links"
import { ValidationError } from "@audit/domain/errors"
import { Effect } from "effect"
import { currentUser } from "../current-user.ts"
import { recipientLocale } from "../notifications/locale.ts"
import { ReferenceStore } from "../references.ts"
import { RateLimiter } from "../shared/rate-limiter.ts"
import { LinkDirectory } from "./links.ts"

/** What the signed-in person may know of up to 100 keys, for the cards of one screen. */
export const resolveLinks = (keys: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const userId = yield* currentUser("links.resolve")
    if (keys.length > LINK_LIMITS.keysPerRequest) {
      return yield* new ValidationError({
        field: "keys",
        message: `At most ${LINK_LIMITS.keysPerRequest} keys at once`,
      })
    }
    yield* (yield* RateLimiter).check("links.resolve", userId)
    const asked = [...new Set(keys)]
    const readable = yield* (yield* ReferenceStore).readableKeys(yield* CurrentActor, asked)
    const views = yield* (yield* LinkDirectory).resolve(userId, readable, {
      locale: yield* recipientLocale(userId),
      fromTab: true,
    })
    return Object.fromEntries(asked.map((key) => [key, views.get(key) ?? HIDDEN_LINK]))
  })

/**
 * Cards for up to 20 addresses the signed-in person is writing, each under the key a save would
 * record; addresses no running provider recognises are left out.
 */
export const previewLinks = (addresses: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const userId = yield* currentUser("links.resolve")
    if (addresses.length > LINK_LIMITS.addressesPerPreview) {
      return yield* new ValidationError({
        field: "addresses",
        message: `At most ${LINK_LIMITS.addressesPerPreview} addresses at once`,
      })
    }
    yield* (yield* RateLimiter).check("links.resolve", userId)
    const directory = yield* LinkDirectory
    const targets = [...new Set(addresses)].flatMap((address) => {
      const target = directory.match(address)
      return target === null ? [] : [target]
    })
    const views = yield* directory.resolve(
      userId,
      targets.map((target) => target.key),
      { locale: yield* recipientLocale(userId), fromTab: true },
    )
    return targets.map((target): LinkPreview => ({
      url: target.url,
      key: target.key,
      view: views.get(target.key) ?? HIDDEN_LINK,
    }))
  })

/** The picker: one provider's matches for the signed-in person. */
export const searchLinks = (input: {
  readonly componentId: string
  readonly linkId: string
  readonly query: string
  readonly limit?: number
}) =>
  Effect.gen(function* () {
    const userId = yield* currentUser("links.search")
    if (input.query.length > LINK_LIMITS.queryLength) {
      return yield* new ValidationError({ field: "query", message: "The search is too long" })
    }
    yield* (yield* RateLimiter).check("links.search", userId)
    const limit = Math.min(Math.max(1, input.limit ?? 10), LINK_LIMITS.searchResults)
    return yield* (yield* LinkDirectory).search(
      userId,
      input.componentId,
      input.linkId,
      input.query,
      limit,
      yield* recipientLocale(userId),
    )
  })
