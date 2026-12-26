import { describe, expect, spyOn, test } from "bun:test"
import { ChangeSet, Text } from "@codemirror/state"
import * as Y from "yjs"
import type { JsonNode } from "../src/json.ts"
import { fromSource, toSource } from "../src/source.ts"
import { SourceSync } from "../src/source-sync.ts"
import { textEdits } from "../src/text-diff.ts"
import { FIELD, jsonToYdoc, ydocToJson } from "../src/ydoc.ts"

/**
 * Two people on one doc without a server: one in source mode (`SourceSync` over a text buffer),
 * one editing the Yjs document directly as live preview does. Their updates travel in both
 * directions in order but with any delay, interleaved with typing, deleting, flushes and the
 * clock moving past the quiet and longest waits. Words are typed often in the same block, at word
 * boundaries; every schedule is replayed from its seed.
 */

const SEED_DOC = "# Plan ^h1\n\nAlpha ^p1\n\nBeta ^p2\n\n- one ^l1\n- two ^l2\n\nGamma ^p3\n"
/** Each seed block id, and a word of its text that must stay in it. */
const OWNERS: Readonly<Record<string, string>> = {
  h1: "Plan",
  p1: "Alpha",
  p2: "Beta",
  l1: "one",
  l2: "two",
  p3: "Gamma",
}
const SEEDS = 800
const LENGTH = 30

/** A deterministic pseudo-random sequence (mulberry32). */
const random = (seed: number) => {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}

type Step =
  /** The source-mode person types `word` in block `block`, at word boundary `at`. */
  | { readonly kind: "source"; readonly block: number; readonly at: number; readonly word: string }
  /** The live person types `word` in paragraph or heading `block`, at word boundary `at`. */
  | { readonly kind: "live"; readonly block: number; readonly at: number; readonly word: string }
  /** The live person deletes a word they typed earlier. */
  | { readonly kind: "delete"; readonly pick: number }
  /** The oldest update on its way arrives. */
  | { readonly kind: "to live" }
  | { readonly kind: "to source" }
  | { readonly kind: "flush"; readonly force: boolean }
  | { readonly kind: "wait"; readonly ms: number }

const schedule = (seed: number): Step[] => {
  const next = random(seed)
  const steps: Step[] = []
  let words = 0
  for (let index = 0; index < LENGTH; index++) {
    const roll = next()
    const block = Math.floor(next() * 5)
    const at = Math.floor(next() * 4)
    // Upper case, so no generated block id (lower case) can contain a word.
    if (roll < 0.2) steps.push({ kind: "source", block, at, word: `S${words++}X` })
    else if (roll < 0.25) steps.push({ kind: "delete", pick: Math.floor(next() * 8) })
    else if (roll < 0.4) steps.push({ kind: "live", block, at, word: `L${words++}X` })
    else if (roll < 0.55) steps.push({ kind: "to live" })
    else if (roll < 0.7) steps.push({ kind: "to source" })
    else if (roll < 0.85) steps.push({ kind: "flush", force: next() < 0.3 })
    else steps.push({ kind: "wait", ms: [10, 100, 200, 2000][Math.floor(next() * 4)]! })
  }
  return steps
}

/** The characters of a text but its spaces, sorted: equal when the same characters are there. */
const chars = (value: string) => value.replaceAll(" ", "").split("").toSorted().join("")

/** The text of a node, its blocks and inline nodes separated by spaces. */
const textOf = (node: JsonNode): string =>
  node.text ?? (node.content ?? []).map((child) => textOf(child as JsonNode)).join(" ")

/** Every `Y.XmlText` of paragraphs and headings, in document order. */
const blockTexts = (ydoc: Y.Doc, all = false): Y.XmlText[] => {
  const out: Y.XmlText[] = []
  const visit = (node: Y.XmlElement | Y.XmlFragment) => {
    for (const child of node.toArray()) {
      if (child instanceof Y.XmlText && node instanceof Y.XmlElement) {
        if (all || node.nodeName === "paragraph" || node.nodeName === "heading") out.push(child)
      } else if (child instanceof Y.XmlElement) visit(child)
    }
  }
  visit(ydoc.getXmlFragment(FIELD))
  return out
}

/** Runs a schedule to the end and settles it; the problems found, empty when none. */
const play = (steps: ReadonlyArray<Step>, seed: number, trace?: (line: string) => void) => {
  const clientIds = random(seed * 31 + 1)
  const initial = Y.encodeStateAsUpdate(jsonToYdoc(fromSource(SEED_DOC).toJSON()))
  const source = new Y.Doc()
  source.clientID = 1 + Math.floor(clientIds() * 1e9)
  Y.applyUpdate(source, initial)
  const live = new Y.Doc()
  live.clientID = 1 + Math.floor(clientIds() * 1e9)
  Y.applyUpdate(live, initial)
  const blockIds = random(seed)
  const ids = spyOn(crypto, "getRandomValues").mockImplementation((array) => {
    const bytes = new Uint8Array(array!.buffer)
    for (let index = 0; index < bytes.length; index++) bytes[index] = Math.floor(blockIds() * 256)
    return array
  })
  const toLive: Uint8Array[] = []
  const toSourceSide: Uint8Array[] = []
  source.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin !== "remote") toLive.push(update)
  })
  live.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin !== "remote") toSourceSide.push(update)
  })
  let clock = 1000
  let text = Text.empty
  const sync = new SourceSync({
    ydoc: source,
    now: () => clock,
    quietMs: 150,
    maxWaitMs: 1500,
    debounceMs: 1e9,
    view: {
      text: () => text.toString(),
      applyRemote: (changes) => {
        text = changes.apply(text)
      },
    },
  })
  text = Text.of(sync.text.split("\n"))
  const typed: string[] = []
  const deleted: string[] = []
  try {
    for (const step of steps) {
      if (step.kind === "source") {
        const lines = text.toString().split("\n")
        const blocks = lines.flatMap((line, index) => (/ \^[a-z0-9]+$/.test(line) ? [index] : []))
        const index = blocks[step.block % blocks.length]!
        const line = lines[index]!
        // Before the ` ^id`, and before a paragraph's own id that ends its text.
        const idAt = line.lastIndexOf(" ^")
        const own = line.slice(0, idAt).search(/<!--audit:\^[^>]*-->$/)
        const end = own === -1 ? idAt : own
        const spaces = line
          .slice(0, end)
          .split("")
          .flatMap((char, i) => (char === " " ? [i + 1] : []))
        const spot = step.at % (spaces.length + 1)
        const at = text.line(index + 1).from + (spaces[spot] ?? end)
        const insert = spot < spaces.length ? `${step.word} ` : ` ${step.word}`
        const changes = ChangeSet.of({ from: at, insert }, text.length)
        text = changes.apply(text)
        sync.local(changes)
        typed.push(step.word)
      } else if (step.kind === "live") {
        const texts = blockTexts(live)
        const target = texts[step.block % texts.length]!
        const plain: string = target.toString()
        const spots = [0, ...plain.split("").flatMap((char, i) => (char === " " ? [i + 1] : []))]
        target.insert(spots[step.at % spots.length]!, `${step.word} `)
        typed.push(step.word)
      } else if (step.kind === "delete") {
        const own = typed.filter((word) => word.startsWith("L") && !deleted.includes(word))
        const word = own[step.pick % Math.max(own.length, 1)]
        const holder = blockTexts(live, true).find((t) => t.toString().includes(`${word} `))
        if (word === undefined || holder === undefined) continue
        holder.delete(holder.toString().indexOf(`${word} `), word.length + 1)
        deleted.push(word)
      } else if (step.kind === "to live") {
        const update = toLive.shift()
        if (update !== undefined) Y.applyUpdate(live, update, "remote")
      } else if (step.kind === "to source") {
        const update = toSourceSide.shift()
        if (update !== undefined) Y.applyUpdate(source, update, "remote")
      } else if (step.kind === "flush") sync.flush(step.force)
      else clock += step.ms
      trace?.(`${JSON.stringify(step).padEnd(64)} ${JSON.stringify(text.toString())}`)
    }
    // Everything arrives and is written.
    for (
      let round = 0;
      round < 20 && (toLive.length + toSourceSide.length > 0 || sync.dirty);
      round++
    ) {
      for (const update of toLive.splice(0)) Y.applyUpdate(live, update, "remote")
      for (const update of toSourceSide.splice(0)) Y.applyUpdate(source, update, "remote")
      clock += 10_000
      sync.flush(true)
    }

    const problems: string[] = []
    const json = ydocToJson(live)
    if (JSON.stringify(ydocToJson(source)) !== JSON.stringify(json)) problems.push("diverged")
    const content = textOf(json)
    const kept = typed.filter((word) => !deleted.includes(word))
    if (chars(content) !== chars(textOf(fromSource(SEED_DOC).toJSON()) + kept.join(""))) {
      problems.push("characters lost or repeated")
    }
    for (const word of typed) {
      const count = content.split(word).length - 1
      if (deleted.includes(word) ? count !== 0 : count !== 1) problems.push(`${word} ×${count}`)
      else if (count === 1 && !new RegExp(`(^|\\s)${word}(\\s|$)`).test(content)) {
        problems.push(`${word} joined to a word`)
      }
    }
    const holders = new Map<string, string[]>()
    const walk = (node: JsonNode) => {
      const id = node.attrs?.id
      if (typeof id === "string") holders.set(id, [...(holders.get(id) ?? []), textOf(node)])
      for (const child of node.content ?? []) walk(child as JsonNode)
    }
    walk(json)
    for (const [id, texts] of holders) if (texts.length > 1) problems.push(`id ${id} repeated`)
    for (const [id, word] of Object.entries(OWNERS)) {
      if (!(holders.get(id)?.[0] ?? "").includes(word)) problems.push(`id ${id} left ${word}`)
    }
    if (
      JSON.stringify(fromSource(text.toString()).toJSON()) !==
      JSON.stringify(fromSource(toSource(json)).toJSON())
    ) {
      problems.push("the text does not show the doc")
    }
    return problems
  } finally {
    sync.destroy()
    ids.mockRestore()
  }
}

/** The shortest schedule found by dropping steps that still fails, as readable lines. */
const shrunk = (steps: ReadonlyArray<Step>, seed: number): string => {
  let current = [...steps]
  for (let changed = true; changed;) {
    changed = false
    for (let index = 0; index < current.length; index++) {
      const candidate = current.toSpliced(index, 1)
      if (play(candidate, seed).length > 0) {
        current = candidate
        changed = true
        index--
      }
    }
  }
  const lines: string[] = []
  const problems = play(current, seed, (line) => lines.push(line))
  return [`seed ${seed}: ${problems.join(", ")}`, ...lines].join("\n")
}

describe("source mode and live preview converge (simulated)", () => {
  test(`${SEEDS} schedules: every word once, both copies the same, ids on their blocks`, () => {
    for (let seed = 1; seed <= SEEDS; seed++) {
      const steps = schedule(seed)
      if (play(steps, seed).length > 0) throw new Error(shrunk(steps, seed))
    }
  }, 60_000)
})

describe("textEdits", () => {
  test("separate edits stay separate, so text changed between them is left alone", () => {
    expect(textEdits("S2X L0X one", "S2X L0X S3X one")).toEqual([
      { from: 8, to: 8, insert: "S3X " },
    ])
    expect(textEdits("L0X one", "S2X L0X S3X one")).toEqual([
      { from: 0, to: 0, insert: "S2X " },
      { from: 4, to: 4, insert: "S3X " },
    ])
  })

  test("a word typed where it could be read several ways is placed on word boundaries", () => {
    // "S8X " before "S0X" reads the same as "8X S" after its "S".
    expect(textEdits("Beta S0X", "Beta S8X S0X")).toEqual([{ from: 5, to: 5, insert: "S8X " }])
    expect(textEdits("L0X L4X two", "L4X two")).toEqual([{ from: 0, to: 4, insert: "" }])
    expect(textEdits("a 😀😀", "a 😀😀😀")).toEqual([{ from: 6, to: 6, insert: "😀" }])
  })
})
