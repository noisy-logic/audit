/**
 * One model call that answers whole, for a person: actions, digests and doc upkeep. The call is
 * recorded against the person's budget before it is made, with an estimate, and settled with what
 * it really used, also when it fails. No transaction is open while the model answers.
 */
import { type Access, type Allowed, estimateTokens } from "./access.ts"
import type { Feature } from "./config.ts"
import { messageOf, Refused } from "./http.ts"
import type { Models } from "./models.ts"

/** The model's answer to `instructions` and `text`, trimmed; `null` when it said nothing. */
export const generateFor = async (
  deps: { readonly access: Access; readonly models: Models },
  userId: string,
  feature: Feature,
  allowed: Allowed,
  instructions: string,
  text: string,
): Promise<string | null> => {
  const estimate = estimateTokens(instructions + text)
  const usage = await deps.access.reserve({
    userId,
    providerId: allowed.provider.id,
    feature,
    model: allowed.provider.chatModel,
    estimate,
  })
  const answer = await deps.models
    .generate(allowed.provider, [
      { role: "system", content: instructions },
      { role: "user", content: text },
    ])
    .catch(async (error: unknown) => {
      await usage.settle({ inputTokens: estimate, outputTokens: 0 })
      // The provider's failure, by its kind and status: the person is told to try again or ask an admin.
      throw error instanceof Refused ? error : new Refused(502, "provider", messageOf(error))
    })
  await usage.settle(answer)
  const trimmed = answer.text.trim()
  return trimmed === "" ? null : trimmed
}

/** The JSON a model answered, a code fence around it tolerated; `undefined` when it is not JSON. */
export const jsonOf = (text: string): unknown => {
  const bare = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
  try {
    return JSON.parse(bare) as unknown
  } catch {
    return undefined
  }
}
