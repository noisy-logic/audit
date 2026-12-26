import { describe, expect, test } from "bun:test"
import type { EntityRef } from "@audit/domain/docs/schema"
import type { DocId, EntityId } from "@audit/domain/ids"
import { docHref, docLocation, entityHref, taskHref } from "./entity-links.ts"

const id = "00000000-0000-4000-8000-000000000001" as EntityId
const doc = id as string as DocId
const ref = (fields: Partial<EntityRef>): EntityRef => ({
  id,
  restricted: false,
  deleted: false,
  ...fields,
})

describe("entityHref", () => {
  test.each<[string, Partial<EntityRef>, string | undefined]>([
    ["task", { type: "task", projectSlug: "ops", number: 42 }, "/p/ops/t/42"],
    // Readable, but its project is not the reader's to see: the task opens by its id.
    ["task without project", { type: "task", number: 42 }, `/t/${id}`],
    ["task without number", { type: "task", projectSlug: "ops" }, undefined],
    ["project doc", { type: "doc", projectSlug: "ops" }, `/p/ops/docs/${id}`],
    ["space doc", { type: "doc" }, `/docs/${id}`],
    ["project", { type: "project", projectSlug: "ops" }, "/p/ops/board"],
    ["board", { type: "board", projectSlug: "ops" }, "/p/ops/board"],
    ["channel", { type: "channel" }, `/c/${id}`],
    ["message", { type: "message", channelId: id }, `/c/${id}/t/${id}`],
    ["message without channel", { type: "message" }, undefined],
    ["user", { type: "user" }, `/dm/${id}`],
    ["team", { type: "team" }, undefined],
  ])("%s", (_name, fields, expected) => {
    expect(entityHref(ref(fields))).toBe(expected)
  })

  test("restricted and deleted entities have no link", () => {
    expect(entityHref(ref({ type: "task", projectSlug: "ops", number: 1, restricted: true }))).toBe(
      undefined,
    )
    expect(entityHref(ref({ type: "doc", deleted: true }))).toBe(undefined)
  })
})

describe("helpers", () => {
  test("taskHref and docHref", () => {
    expect(taskHref("ops", 7)).toBe("/p/ops/t/7")
    expect(docHref(id, null)).toBe(`/docs/${id}`)
  })

  test("docLocation reads the doc and project of a route path", () => {
    expect(docLocation(`/p/ops/docs/${doc}`)).toEqual({ docId: doc, projectSlug: "ops" })
    expect(docLocation(`/docs/${doc}/`)).toEqual({ docId: doc, projectSlug: null })
    expect(docLocation("/docs")).toEqual({ docId: null, projectSlug: null })
    expect(docLocation("/p/ops/board")).toEqual({ docId: null, projectSlug: "ops" })
  })
})
