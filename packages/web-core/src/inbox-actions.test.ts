import "../test/dom.ts"
import { expect, test } from "bun:test"
import type { EntityId, NotificationId } from "@audit/domain/ids"
import type { Notification } from "@audit/domain/notifications/schema"
import { QueryClient } from "@tanstack/query-core"
import { serveApi } from "../test/api.ts"

const { setNotificationsArchived } = await import("./inbox-actions.ts")
const { keys, notificationsQuery } = await import("./queries.ts")

const note = (id: string): Notification => ({
  id: id as NotificationId,
  kind: "mention",
  entityId: "01a2b3c4-0000-7000-8000-0000000000e1" as EntityId,
  actorId: null,
  payload: {},
  groupKey: id,
  readAt: null,
  archivedAt: null,
  createdAt: new Date("2026-06-10T12:00:00Z"),
})

test("an item archived while the list loads does not come back with the older answer", async () => {
  const queryClient = new QueryClient()
  const shown = () =>
    queryClient
      .getQueryData<ReadonlyArray<Notification>>(keys.notificationList(false))
      ?.map((item) => item.id as string)
  const kept = note("01a2b3c4-0000-7000-8000-00000000000a")
  const gone = note("01a2b3c4-0000-7000-8000-00000000000b")
  queryClient.setQueryData(keys.notificationList(false), [kept, gone])

  let archived = false
  let answerOld = () => {}
  let lists = 0
  serveApi(({ method, url }) => {
    if (method === "POST" && url.pathname.endsWith("/archive")) {
      archived = true
      return new Response(null, { status: 204 })
    }
    if (url.pathname !== "/api/notifications") return undefined
    lists += 1
    const body = JSON.stringify(archived ? [kept] : [kept, gone])
    const answer = () => new Response(body, { headers: { "content-type": "application/json" } })
    if (lists > 1) return answer()
    return new Promise((resolve) => {
      answerOld = () => resolve(answer())
    })
  })
  const loading = queryClient.fetchQuery(notificationsQuery(false)).catch(() => undefined)
  await Bun.sleep(5)
  const done = setNotificationsArchived(queryClient, [gone], true)
  await Bun.sleep(0)
  expect(shown()).toEqual([kept.id])
  answerOld()
  await Promise.all([loading, done])
  await Bun.sleep(5)
  expect(shown()).toEqual([kept.id])
})
