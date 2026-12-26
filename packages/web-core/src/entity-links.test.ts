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
    ["task", { type: "task", projectSlug: "OPS", number: 42 }, "/p/OPS/t/42"],
    ["task without project", { type: "task", number: 42 }, undefined],
    ["task without number", { type: "task", projectSlug: "OPS" }, undefined],
    ["project doc", { type: "doc", projectSlug: "OPS" }, `/p/OPS/docs/${id}`],
    ["space doc", { type: "doc" }, `/docs/${id}`],
    ["project", { type: "project", projectSlug: "OPS" }, "/p/OPS/board"],
    ["board", { type: "board", projectSlug: "OPS" }, "/p/OPS/board"],
    ["channel", { type: "channel" }, `/c/${id}`],
    ["message", { type: "message", channelId: id }, `/c/${id}/t/${id}`],
    ["message without channel", { type: "message" }, undefined],
    ["user", { type: "user" }, `/dm/${id}`],
    ["team", { type: "team" }, undefined],
  ])("%s", (_name, fields, expected) => {
    expect(entityHref(ref(fields))).toBe(expected)
  })

  test("restricted and deleted entities have no link", () => {
    expect(entityHref(ref({ type: "task", projectSlug: "OPS", number: 1, restricted: true }))).toBe(
      undefined,
    )
    expect(entityHref(ref({ type: "doc", deleted: true }))).toBe(undefined)
  })
})

describe("helpers", () => {
  test("taskHref and docHref", () => {
    expect(taskHref("OPS", 7)).toBe("/p/OPS/t/7")
    expect(docHref(id, null)).toBe(`/docs/${id}`)
  })

  test("docLocation reads the doc and project of a route path", () => {
    expect(docLocation(`/p/OPS/docs/${doc}`)).toEqual({ docId: doc, projectSlug: "OPS" })
    expect(docLocation(`/docs/${doc}/`)).toEqual({ docId: doc, projectSlug: null })
    expect(docLocation("/docs")).toEqual({ docId: null, projectSlug: null })
    expect(docLocation("/p/OPS/board")).toEqual({ docId: null, projectSlug: "OPS" })
  })
})
