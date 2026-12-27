import { CurrentActor } from "@audit/domain/actor"
import { Forbidden } from "@audit/domain/errors"
import type { SetupInput } from "@audit/domain/identity/schema"
import { Effect } from "effect"
import { turnOnAtSetup } from "../components/commands.ts"
import { completeSetup } from "./commands.ts"
import { SetupToken } from "./setup-token.ts"

/**
 * Claims the workspace with the one-time setup token, turning on the official components chosen
 * with it (`input.components`) in the same step: the workspace exists with all of them on, or,
 * when one fails, neither the workspace nor any of them does. The setup runs as the system, since
 * nobody is signed in yet, and the token is destroyed once it succeeded.
 */
export const completeSetupWithToken = (input: SetupInput) =>
  Effect.gen(function* () {
    const setupToken = yield* SetupToken
    if (!(yield* setupToken.matches(input.token))) {
      return yield* new Forbidden({ action: "workspace.setup", message: "Invalid setup token" })
    }
    yield* turnOnAtSetup(input.components ?? [], completeSetup.execute(input)).pipe(
      Effect.provideService(CurrentActor, { _tag: "system", reason: "setup" } as const),
    )
    yield* setupToken.destroy
  })
