/**
 * The workspace accent as the interface draws it, worked out from the colour the workspace picked
 * with WCAG's own luminance, for each theme:
 * - the fill keeps 3:1 against the page, so the accent used as text, a border or a focus ring
 *   stays visible: darkened (light theme) or lightened (dark theme) only as far as that takes;
 * - the text on the fill is white or black, whichever reads better, at 4.5:1 or more; where
 *   neither reaches it (a fill at mid luminance), the fill moves a little away from the text;
 * - under the pointer the fill moves further from its text, so the contrast only grows.
 * `tokens.css` reads the result from `--workspace-accent-*`; without them it is the app's indigo.
 */

/** A colour in linear-light sRGB, each channel 0 to 1. */
type Linear = readonly [number, number, number]

/** The text drawn on the accent: `tokens.css` names both (`--on-accent-white`, `-black`). */
export type AccentText = "white" | "black"

export interface AccentTheme {
  /** `#rrggbb` */
  readonly fill: string
  readonly text: AccentText
  /** `#rrggbb` */
  readonly hover: string
}

export interface Accent {
  readonly light: AccentTheme
  readonly dark: AccentTheme
}

// Luminance of the greys of `tokens.css` (a neutral OKLCH lightness `l` has luminance l³).
const grey = (lightness: number) => lightness ** 3
/** The text colours on the accent: `--on-accent-white` and `--on-accent-black`. */
const TEXT: Readonly<Record<AccentText, number>> = { white: grey(0.985), black: grey(0.145) }
/** The surfaces the accent sits on: `surface`, `elevated`, `recessed` of each theme. */
const PAGES = {
  light: [grey(1), grey(0.98), grey(0.96)],
  dark: [grey(0.17), grey(0.12), grey(0.15)],
} as const

// Aimed a little above the thresholds, so the 8-bit colour written out still reaches them.
const TEXT_RATIO = 4.55
const PAGE_RATIO = 3.02

const toLinear = (channel: number) =>
  channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
const toGamma = (channel: number) =>
  channel <= 0.0031308 ? channel * 12.92 : 1.055 * channel ** (1 / 2.4) - 0.055

/** WCAG relative luminance. */
const luminance = ([r, g, b]: Linear) => 0.2126 * r + 0.7152 * g + 0.0722 * b

/** WCAG contrast ratio of two luminances. */
export const contrastRatio = (a: number, b: number) =>
  (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)

/** `#rrggbb` to linear sRGB; `undefined` for anything else. */
const parseHex = (hex: string): Linear | undefined => {
  const match = /^#([0-9a-f]{6})$/i.exec(hex.trim())
  if (match === null) return undefined
  const value = Number.parseInt(match[1]!, 16)
  return [16, 8, 0].map((shift) => toLinear(((value >> shift) & 0xff) / 255)) as unknown as Linear
}

export const hexLuminance = (hex: string): number | undefined => {
  const colour = parseHex(hex)
  return colour === undefined ? undefined : luminance(colour)
}

/**
 * `colour` as `#rrggbb`, each channel rounded by `round`: a colour moved towards black is rounded
 * down and one moved towards white up, so the 8 bits never undo the contrast it was moved for.
 */
const toHex = (colour: Linear, round: (value: number) => number) =>
  `#${colour
    .map((channel) =>
      Math.min(255, Math.max(0, round(toGamma(Math.min(1, Math.max(0, channel))) * 255)))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`

/**
 * `colour` moved to luminance `target`, keeping its hue: scaled down towards black, or mixed with
 * white upwards (both stay inside sRGB).
 */
const withLuminance = (colour: Linear, target: number): Linear => {
  const now = luminance(colour)
  if (target <= now)
    return colour.map((channel) => (now === 0 ? 0 : (channel * target) / now)) as unknown as Linear
  const share = (target - now) / (1 - now)
  return colour.map((channel) => channel + (1 - channel) * share) as unknown as Linear
}

/** The luminance at which `text` reaches `ratio`: the fill may be no lighter (white) or darker. */
const textBound = (text: AccentText, ratio: number) =>
  text === "white" ? (TEXT.white + 0.05) / ratio - 0.05 : ratio * (TEXT.black + 0.05) - 0.05

const themeOf = (picked: Linear, theme: "light" | "dark", hoverShare: number): AccentTheme => {
  // 3:1 on the page: in light at most as light as the darkest page allows, in dark at least as
  // light as the lightest page asks.
  const pages = PAGES[theme]
  const bound =
    theme === "light"
      ? (Math.min(...pages) + 0.05) / PAGE_RATIO - 0.05
      : PAGE_RATIO * (Math.max(...pages) + 0.05) - 0.05
  const own = luminance(picked)
  const moved = (theme === "light" && own > bound) || (theme === "dark" && own < bound)
  let fill = moved ? withLuminance(picked, bound) : picked
  let round = moved ? (theme === "light" ? Math.floor : Math.ceil) : Math.round
  const level = luminance(fill)
  const text: AccentText =
    contrastRatio(level, TEXT.white) >= contrastRatio(level, TEXT.black) ? "white" : "black"
  if (contrastRatio(level, TEXT[text]) < TEXT_RATIO) {
    fill = withLuminance(fill, textBound(text, TEXT_RATIO))
    round = text === "white" ? Math.floor : Math.ceil
  }
  // Under the pointer: further from the text, towards black under white text, white under black.
  const away = text === "white" ? 0 : 1
  const gammaFill = fill.map(toGamma)
  const hover = gammaFill.map((channel) =>
    toLinear(channel + (away - channel) * hoverShare),
  ) as unknown as Linear
  return {
    fill: toHex(fill, round),
    text,
    hover: toHex(hover, away === 0 ? Math.floor : Math.ceil),
  }
}

/** The accent of both themes for the workspace's `#rrggbb`; `undefined` for anything else. */
export const accentOf = (hex: string): Accent | undefined => {
  const picked = parseHex(hex)
  if (picked === undefined) return undefined
  return { light: themeOf(picked, "light", 0.12), dark: themeOf(picked, "dark", 0.18) }
}

const PROPERTIES = [
  "--workspace-accent",
  "--workspace-accent-fill",
  "--workspace-accent-fg",
  "--workspace-accent-hover",
  "--workspace-accent-fill-dark",
  "--workspace-accent-fg-dark",
  "--workspace-accent-hover-dark",
]

/** Sets the workspace accent on `<html>`; the stylesheet's indigo when `hex` is not `#rrggbb`. */
export const applyAccent = (hex: string | undefined): void => {
  const style = document.documentElement.style
  const accent = hex === undefined ? undefined : accentOf(hex)
  if (hex === undefined || accent === undefined) {
    for (const property of PROPERTIES) style.removeProperty(property)
    return
  }
  const text = (choice: AccentText) => `var(--on-accent-${choice})`
  style.setProperty("--workspace-accent", hex)
  style.setProperty("--workspace-accent-fill", accent.light.fill)
  style.setProperty("--workspace-accent-fg", text(accent.light.text))
  style.setProperty("--workspace-accent-hover", accent.light.hover)
  style.setProperty("--workspace-accent-fill-dark", accent.dark.fill)
  style.setProperty("--workspace-accent-fg-dark", text(accent.dark.text))
  style.setProperty("--workspace-accent-hover-dark", accent.dark.hover)
}
