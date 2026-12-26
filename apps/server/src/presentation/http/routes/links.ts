/**
 * `GET /api/links/image/<token>`: an image on a link card (an avatar), fetched by the server
 * through the token the card carries, for signed-in members only. Plain bytes, so outside the
 * contract.
 */
import { linkImage } from "@audit/application/components/links"
import { Effect, type ManagedRuntime } from "effect"
import type { Hono } from "hono"
import type { AppEnv } from "../env.ts"
import type { ServerServices } from "../services.ts"
import { route } from "./files.ts"

export const linkRoutes = (
  app: Hono<AppEnv>,
  runtime: ManagedRuntime.ManagedRuntime<ServerServices, unknown>,
): void => {
  app.get("/api/links/image/:token", (c) =>
    route(
      runtime,
      c,
      "http GET /api/links/image/:token",
      linkImage(c.req.param("token")).pipe(
        Effect.map((image) =>
          image === null
            ? new Response(null, { status: 404 })
            : new Response(image.bytes, {
                headers: {
                  "content-type": image.type,
                  "cache-control": "private, max-age=3600",
                  "x-content-type-options": "nosniff",
                  "content-security-policy": "default-src 'none'; sandbox",
                },
              }),
        ),
      ),
    ),
  )
}
