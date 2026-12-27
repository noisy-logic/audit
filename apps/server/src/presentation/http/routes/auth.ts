/**
 * Sign-in routes that are browser navigations or belong to a provider, so plain HTTP:
 *
 *   GET /api/auth/redirect/callback/<tag>   a redirect provider sends the browser back here
 *   GET /api/auth/recover/<token>     the owner's one-time recovery link (`audit auth recover`)
 *   /api/auth/<provider>/…           the active provider's own pages for the signed-in person
 *
 * The first two answer with a redirect that is never cached and sends no referrer, so neither the
 * code nor the token leaves through a later page.
 */
import { RECOVERY_PATH, selfService, useRecoveryLink } from "@audit/application/auth/account"
import { REDIRECT_CALLBACK_PATH } from "@audit/application/auth/provider"
import { finishRedirect } from "@audit/application/auth/redirect"
import { RequestMeta } from "@audit/application/request"
import { Sessions } from "@audit/application/identity/sessions"
import { errorStatus } from "@audit/contracts/errors"
import { Effect, type ManagedRuntime } from "effect"
import type { Context, Hono } from "hono"
import { requestMeta } from "../contract/authenticate.ts"
import type { AppEnv } from "../env.ts"
import { sessionHeaders } from "../middleware/client-ip.ts"
import { runResponse } from "../run.ts"
import type { ServerServices } from "../services.ts"

const redirect = (location: string, setCookies: ReadonlyArray<string>) => {
  const headers = new Headers({
    location,
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
  })
  for (const cookie of setCookies) headers.append("set-cookie", cookie)
  return new Response(null, { status: 302, headers })
}

const failure = (error: { readonly _tag: keyof typeof errorStatus; readonly message?: string }) =>
  new Response(JSON.stringify({ _tag: error._tag, message: error.message ?? "" }), {
    status: errorStatus[error._tag],
    headers: { "content-type": "application/json" },
  })

export const authRoutes = (
  app: Hono<AppEnv>,
  runtime: ManagedRuntime.ManagedRuntime<ServerServices, unknown>,
): void => {
  const run = (
    c: Context<AppEnv>,
    span: string,
    effect: Effect.Effect<Response, never, ServerServices>,
  ) =>
    runResponse(runtime, c, span, effect.pipe(Effect.provideService(RequestMeta, requestMeta(c))))

  app.get(`${REDIRECT_CALLBACK_PATH}/:tag`, (c) =>
    run(
      c,
      "http GET /api/auth/redirect/callback",
      Effect.gen(function* () {
        const headers = sessionHeaders(c.req.raw.headers, c.var.clientIp)
        const session = yield* (yield* Sessions).resolve(headers).pipe(Effect.option)
        const owner =
          session._tag === "None"
            ? null
            : {
                userId: session.value.actor.userId,
                sessionId: session.value.sessionId,
                role: session.value.actor.role,
              }
        const url = new URL(c.req.url)
        const outcome = yield* finishRedirect(url.pathname, url.searchParams, { headers }, owner)
        return redirect(outcome.location, outcome.setCookies)
      }).pipe(
        Effect.catchTags({
          AuthUnavailable: () => Effect.succeed(redirect("/sign-in?error=unavailable", [])),
          ValidationError: () => Effect.succeed(redirect("/sign-in?error=refused", [])),
        }),
      ),
    ),
  )

  // Opening the link only shows a button: link previews and scanners fetch it with GET or HEAD,
  // and must not use it up. The form posts back to this same address. The link's token never
  // leaves the origin (`same-origin`); `no-referrer` would also make browsers send `Origin: null`
  // with the form, which the origin guard refuses.
  app.get(`${RECOVERY_PATH}:token`, () => {
    const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="same-origin"><title>Recover sign-in</title></head><body><main><h1>Recover sign-in</h1><p>This one-time link signs the owner in to the sign-in settings only.</p><form method="post"><button type="submit">Continue</button></form></main></body></html>`
    return new Response(page, {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "referrer-policy": "same-origin",
      },
    })
  })

  app.post(`${RECOVERY_PATH}:token`, (c) =>
    run(
      c,
      "http POST /api/auth/recover",
      Effect.gen(function* () {
        const headers = sessionHeaders(c.req.raw.headers, c.var.clientIp)
        const cookie = yield* useRecoveryLink(c.req.param("token"), { headers })
        return cookie === null
          ? redirect("/sign-in?error=recovery", [])
          : redirect("/settings/sign-in", [cookie])
      }),
    ),
  )

  app.all("/api/auth/:providerId/*", (c) =>
    run(
      c,
      "http /api/auth/<provider>",
      selfService(
        c.req.param("providerId"),
        new Request(c.req.raw, { headers: sessionHeaders(c.req.raw.headers, c.var.clientIp) }),
        sessionHeaders(c.req.raw.headers, c.var.clientIp),
      ).pipe(
        Effect.catchTags({
          Unauthorized: (error) => Effect.succeed(failure(error)),
          NotFound: () => Effect.succeed(new Response(null, { status: 404 })),
          AuthUnavailable: (error) => Effect.succeed(failure(error)),
          RateLimited: () => Effect.succeed(failure({ _tag: "RateLimited" })),
        }),
      ),
    ),
  )
}
