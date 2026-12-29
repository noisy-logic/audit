import { expect, test } from "bun:test"
import { isAppRoute } from "./app-shell.ts"

test("every app route gets the shell offline, and no server path does", () => {
  for (const path of [
    "/",
    "/inbox",
    "/p/engineering/board",
    "/x/mail/threads/1",
    "/settings/x/mail",
  ])
    expect(isAppRoute(path)).toBe(true)
  for (const path of [
    "/api/tasks",
    "/api/components/mail/messages",
    "/hooks/mail/push",
    "/components/mail/1.0.0/web.js",
    "/files/abc",
    "/ical/token.ics",
    "/assets/app-1.js",
    "/collab",
    "/healthz",
  ])
    expect(isAppRoute(path)).toBe(false)
})
