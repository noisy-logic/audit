import { describe, expect, test } from "bun:test"
import * as Y from "yjs"
import { fragmentJson, TEXT_FIELD } from "./reading.ts"

const encode = (type: Y.XmlText, index: number) =>
  btoa(
    String.fromCharCode(
      ...Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(type, index)),
    ),
  )

const paragraph = (text: string, attributes?: Record<string, unknown>) => {
  const element = new Y.XmlElement("paragraph")
  const run = new Y.XmlText()
  run.insert(0, text, attributes)
  element.insert(0, [run])
  return { element, run }
}

describe("fragmentJson with comment anchors", () => {
  test("marks the commented text across marks and paragraphs, and follows later edits", () => {
    const doc = new Y.Doc()
    const fragment = doc.getXmlFragment(TEXT_FIELD)
    const first = paragraph("Hello world")
    const second = paragraph("Second line")
    fragment.insert(0, [first.element, second.element])
    first.run.format(6, 5, { bold: {} })
    const anchor = { id: "c1", from: encode(first.run, 6), to: encode(second.run, 6) }

    // Text typed before the range moves it.
    first.run.insert(0, ">> ")

    const json = fragmentJson(fragment, [anchor])
    const runs = (json.content ?? []).map((block) =>
      (block.content ?? []).map((run) => ({
        text: run.text,
        comment: run.marks?.some((mark) => mark.type === "comment") === true,
        bold: run.marks?.some((mark) => mark.type === "bold") === true,
      })),
    )
    expect(runs).toEqual([
      [
        { text: ">> Hello ", comment: false, bold: false },
        { text: "world", comment: true, bold: true },
      ],
      [
        { text: "Second", comment: true, bold: false },
        { text: " line", comment: false, bold: false },
      ],
    ])
  })

  test("drops a comment whose text was deleted", () => {
    const doc = new Y.Doc()
    const fragment = doc.getXmlFragment(TEXT_FIELD)
    const only = paragraph("Gone soon")
    fragment.insert(0, [only.element])
    const anchor = { id: "c1", from: encode(only.run, 0), to: encode(only.run, 4) }
    only.run.delete(0, 4)

    const marks = (fragmentJson(fragment, [anchor]).content ?? [])
      .flatMap((block) => block.content ?? [])
      .flatMap((run) => run.marks ?? [])
    expect(marks).toEqual([])
  })
})
