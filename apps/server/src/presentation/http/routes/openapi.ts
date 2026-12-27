import type { Hono } from "hono"
import type { AppEnv } from "../env.ts"

/** The OpenAPI document of every API the server serves, core's and its features', built once. */
export const openApiRoute = (app: Hono<AppEnv>, document: object): void => {
  const body = JSON.stringify(document)
  app.get(
    "/api/openapi.json",
    () => new Response(body, { headers: { "content-type": "application/json" } }),
  )
}
