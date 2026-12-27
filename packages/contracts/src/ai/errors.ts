import { AiUnavailable as DomainAiUnavailable } from "@audit/domain/ai/errors"
import { HttpApiSchema } from "effect/http-api"

/** No model provider answers: the assistant is unavailable, not the request wrong. */
export const AiUnavailable = HttpApiSchema.status(503)(DomainAiUnavailable)
