import { describe, expect, test } from "bun:test"
import { accentOf, contrastRatio, hexLuminance } from "../src/accent.ts"

const grey = (lightness: number) => lightness ** 3
// The text on the accent and the pages of `tokens.css`, as luminance.
const ON = { white: grey(0.985), black: grey(0.145) }
const PAGES = {
  light: { surface: grey(1), elevated: grey(0.98), recessed: grey(0.96) },
  dark: { surface: grey(0.17), elevated: grey(0.12), recessed: grey(0.15) },
}

const hex = (value: number) => `#${value.toString(16).padStart(6, "0")}`
// Those the review measured, the kit's presets, the extremes, and a grid of 8 steps a channel.
const steps = [0x00, 0x24, 0x49, 0x6d, 0x92, 0xb6, 0xdb, 0xff]
const accents = [
  0x00ff00,
  0x00ffff,
  0x22c55e,
  0x0000ff,
  0x000000,
  0xffffff,
  0xffff00,
  0x4f46e5,
  0x2554ca,
  0x773ac1,
  0x05893e,
  0x0f9293,
  0xcc272e,
  0xd9a514,
  ...steps.flatMap((r) => steps.flatMap((g) => steps.map((b) => (r << 16) | (g << 8) | b))),
].map(hex)

const luminanceOf = (value: string) => {
  const level = hexLuminance(value)
  if (level === undefined) throw new Error(`not a colour: ${value}`)
  return level
}

describe("the workspace accent", () => {
  for (const theme of ["light", "dark"] as const)
    test(`in ${theme}: its text reads at 4.5:1, at rest and under the pointer, and it keeps 3:1 on every page`, () => {
      const failures: Array<string> = []
      for (const picked of accents) {
        const accent = accentOf(picked)![theme]
        const fill = luminanceOf(accent.fill)
        const text = ON[accent.text]
        for (const [state, level] of [
          ["fill", fill],
          ["hover", luminanceOf(accent.hover)],
        ] as const) {
          const ratio = contrastRatio(level, text)
          if (ratio < 4.5) failures.push(`${picked} ${state}: text ${ratio.toFixed(2)}`)
        }
        for (const [page, level] of Object.entries(PAGES[theme])) {
          const ratio = contrastRatio(fill, level)
          if (ratio < 3) failures.push(`${picked} on ${page}: ${ratio.toFixed(2)}`)
        }
      }
      expect(failures).toEqual([])
    })

  test("leaves the app's indigo as it is, with white text, in both themes", () => {
    expect(accentOf(hex(0x4f46e5))).toEqual({
      light: expect.objectContaining({ fill: hex(0x4f46e5), text: "white" }),
      dark: expect.objectContaining({ fill: hex(0x4f46e5), text: "white" }),
    })
  })

  test("a light accent keeps its light fill and takes black text where that reads better", () => {
    expect(accentOf(hex(0xffff00))?.dark).toEqual(
      expect.objectContaining({ fill: hex(0xffff00), text: "black" }),
    )
  })

  test("is nothing for what is not #rrggbb", () => {
    expect(accentOf("indigo")).toBeUndefined()
  })
})
