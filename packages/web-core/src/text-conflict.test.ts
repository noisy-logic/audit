import { describe, expect, test } from "bun:test"
import { Conflict } from "@audit/domain/errors"
import { joinDocs, joinLines, saveText, TextConflict } from "./text-conflict.ts"

/** A server holding one text at a version, refusing a save made on another version. */
const server = (text: string, version: number) => {
  const state = { text, version, sent: [] as Array<[string, number | undefined]> }
  return {
    state,
    send: async (value: string, at: number | undefined) => {
      state.sent.push([value, at])
      if (at !== undefined && at !== state.version) throw new Conflict({ message: "stale" })
      state.text = value
      state.version += 1
      return state.version
    },
    latest: async () => ({ value: state.text, version: state.version }),
  }
}
const same = (a: string, b: string) => a === b

describe("saveText", () => {
  test("a save over the version it started from goes through", async () => {
    const remote = server("Draft", 1)
    await saveText({ base: { value: "Draft", version: 1 }, mine: "Mine", same, ...remote })
    expect(remote.state.text).toBe("Mine")
  })

  test("another field changed meanwhile: the text goes again on top of it", async () => {
    const remote = server("Draft", 3)
    await saveText({ base: { value: "Draft", version: 1 }, mine: "Mine", same, ...remote })
    expect(remote.state.text).toBe("Mine")
    expect(remote.state.sent).toEqual([
      ["Mine", 1],
      ["Mine", 3],
    ])
  })

  test("the text changed meanwhile: nothing is overwritten and both are offered", async () => {
    const remote = server("Draft. Their line.", 2)
    const saving = saveText({
      base: { value: "Draft", version: 1 },
      mine: "Draft. Mine.",
      same,
      ...remote,
    })
    const conflict = await saving.catch((error: unknown) => error)
    expect(conflict).toBeInstanceOf(TextConflict)
    expect((conflict as TextConflict<string>).theirs).toBe("Draft. Their line.")
    expect((conflict as TextConflict<string>).version).toBe(2)
    expect(remote.state.text).toBe("Draft. Their line.")
  })

  test("both, one after the other", () => {
    expect(joinLines("Theirs", "Mine")).toBe("Theirs\nMine")
    expect(joinLines("", "Mine")).toBe("Mine")
    const doc = (text: string) => ({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text }] }],
    })
    expect(joinDocs(doc("A"), doc("B"))).toEqual({
      type: "doc",
      content: [...doc("A").content, ...doc("B").content],
    })
  })
})
