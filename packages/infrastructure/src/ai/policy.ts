/**
 * Where AI providers may be reached: public addresses only, unless the operator allows private
 * ones (`AI_ALLOW_PRIVATE_BASE_URL`, for a model server on the local network).
 */
import { Config, Context, Effect, Layer } from "effect"

export interface AiEndpointPolicyShape {
  readonly allowPrivate: boolean
}

export class AiEndpointPolicy extends Context.Service<AiEndpointPolicy, AiEndpointPolicyShape>()(
  "@audit/infrastructure/AiEndpointPolicy",
) {}

/** The policy from the environment. */
export const aiEndpointPolicyLayer = Layer.effect(
  AiEndpointPolicy,
  Effect.map(
    Config.Boolean("AI_ALLOW_PRIVATE_BASE_URL").pipe(Config.withDefault(false)),
    (allowPrivate) => AiEndpointPolicy.of({ allowPrivate }),
  ),
)
