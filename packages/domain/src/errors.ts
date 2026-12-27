/**
 * Errors shared by every command and query. They carry no transport detail: `@audit/contracts`
 * gives each its HTTP status, and RPC sends them as they are.
 */
import { Schema } from "effect"

export class Unauthorized extends Schema.TaggedError<Unauthorized>()("Unauthorized", {
  message: Schema.String,
}) {}

export class Forbidden extends Schema.TaggedError<Forbidden>()("Forbidden", {
  action: Schema.String,
  message: Schema.String,
}) {}

export class NotFound extends Schema.TaggedError<NotFound>()("NotFound", {
  entity: Schema.String,
  id: Schema.String,
}) {}

/** A stale write or a uniqueness clash; `current` holds the latest state when there is one. */
export class Conflict extends Schema.TaggedError<Conflict>()("Conflict", {
  message: Schema.String,
  current: Schema.optionalKey(Schema.Unknown),
}) {}

export class ValidationError extends Schema.TaggedError<ValidationError>()("ValidationError", {
  message: Schema.String,
  field: Schema.optionalKey(Schema.String),
}) {}

export class RateLimited extends Schema.TaggedError<RateLimited>()("RateLimited", {
  retryAfterSeconds: Schema.Finite,
}) {}

/**
 * The sign-in provider cannot answer (down, not loaded, or the server is in recovery mode). Never
 * an `Unauthorized`: a client that took it for one would forget a session that is still valid.
 */
export class AuthUnavailable extends Schema.TaggedError<AuthUnavailable>()("AuthUnavailable", {
  message: Schema.String,
}) {}
