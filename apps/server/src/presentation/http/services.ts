import type { ComponentRuntime } from "@audit/application/components/ports"
import type { AuthProviders } from "@audit/application/auth/provider"
import type { SignInGuard } from "@audit/application/auth/sign-in"
import type { CurrentSession, Sessions } from "@audit/application/identity/sessions"
import type { HttpExchange } from "./contract/exchange.ts"
import type { SetupToken } from "@audit/application/identity/setup-token"
import type { Presence } from "@audit/application/realtime/presence"
import type { Realtime } from "@audit/application/realtime/realtime"
import type { ApplicationServices } from "@audit/application/services"
import type { RateLimiter } from "@audit/application/shared/rate-limiter"

/** What the HTTP and RPC handlers may require; the server runtime provides all of it. */
export type ServerServices =
  | ApplicationServices
  | Sessions
  | RateLimiter
  | SetupToken
  | Presence
  | Realtime
  | ComponentRuntime
  | AuthProviders
  | SignInGuard

/** What contract handlers may require: the server's services and the exchange `mountApi` adds. */
export type HandlerServices = ServerServices | HttpExchange | CurrentSession
