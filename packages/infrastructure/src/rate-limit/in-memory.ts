/**
 * Fixed-window, in-memory rate limiting for unauthenticated endpoints (invite joins) and password
 * confirmations. One process serves the workspace, so memory is the right store.
 */
import { RateLimiter } from "@audit/application/shared/rate-limiter"
import { RateLimited } from "@audit/domain/errors"
import { Effect, Layer } from "effect"

const refused = (resetAt: number, now: number) =>
  Effect.fail(new RateLimited({ retryAfterSeconds: Math.ceil((resetAt - now) / 1000) }))

export const rateLimiterLayer = (limits: Record<string, { max: number; windowMs: number }>) =>
  Layer.sync(RateLimiter, () => {
    const windows = new Map<string, { count: number; resetAt: number }>()
    return RateLimiter.of({
      check: (bucket, key) =>
        Effect.suspend(() => {
          const limit = limits[bucket]
          if (limit === undefined) return Effect.void
          const now = Date.now()
          const id = `${bucket}:${key}`
          const current = windows.get(id)
          if (current === undefined || current.resetAt <= now) {
            if (windows.size > 10_000) {
              for (const [k, v] of windows) if (v.resetAt <= now) windows.delete(k)
            }
            windows.set(id, { count: 1, resetAt: now + limit.windowMs })
            return Effect.void
          }
          current.count++
          if (current.count <= limit.max) return Effect.void
          return refused(current.resetAt, now)
        }),
      peek: (bucket, key) =>
        Effect.suspend(() => {
          const limit = limits[bucket]
          const current = windows.get(`${bucket}:${key}`)
          const now = Date.now()
          if (limit === undefined || current === undefined || current.resetAt <= now) {
            return Effect.void
          }
          return current.count < limit.max ? Effect.void : refused(current.resetAt, now)
        }),
    })
  })
