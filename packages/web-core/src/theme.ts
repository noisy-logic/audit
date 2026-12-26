/**
 * Theme state: the person's theme and density on this device, the system's colour scheme, and
 * what they set on `<html>`. A device choice wins once made; until then the workspace default
 * applies. `public/theme-init.js` applies the stored theme before the first paint.
 */
import type { Readable } from "./store.ts"

export type ThemeMode = "light" | "dark" | "system"
export type ResolvedTheme = "light" | "dark"
export type Density = "comfortable" | "compact"

export const THEME_MODES: ReadonlyArray<ThemeMode> = ["light", "dark", "system"]
export const DENSITIES: ReadonlyArray<Density> = ["comfortable", "compact"]

export const THEME_STORAGE_KEY = "audit.theme"
export const DENSITY_STORAGE_KEY = "audit.density"

const readStorage = <T extends string>(key: string, allowed: ReadonlyArray<T>): T | undefined => {
  try {
    const value = window.localStorage.getItem(key)
    return allowed.find((candidate) => candidate === value)
  } catch {
    return undefined
  }
}

const writeStorage = (key: string, value: string) => {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // Storage can be disabled (private mode); the preference then lasts for the page only.
  }
}

/** The theme chosen on this device, if any. */
export const storedTheme = (): ThemeMode | undefined => readStorage(THEME_STORAGE_KEY, THEME_MODES)

/** The density chosen on this device, if any. */
export const storedDensity = (): Density | undefined => readStorage(DENSITY_STORAGE_KEY, DENSITIES)

export const saveTheme = (theme: ThemeMode): void => writeStorage(THEME_STORAGE_KEY, theme)

export const saveDensity = (density: Density): void => writeStorage(DENSITY_STORAGE_KEY, density)

const DARK_SCHEME = "(prefers-color-scheme: dark)"

/** Whether the system asks for dark colours. */
export const systemDark: Readable<boolean> = {
  get: () => typeof window !== "undefined" && window.matchMedia(DARK_SCHEME).matches,
  subscribe: (listener) => {
    const media = window.matchMedia(DARK_SCHEME)
    media.addEventListener("change", listener)
    return () => media.removeEventListener("change", listener)
  },
}

export const resolveTheme = (theme: ThemeMode, dark: boolean): ResolvedTheme =>
  theme === "system" ? (dark ? "dark" : "light") : theme

/** Puts the resolved theme on `<html>`: the `dark` class and the native controls' scheme. */
export const applyTheme = (theme: ResolvedTheme): void => {
  const root = document.documentElement
  root.classList.toggle("dark", theme === "dark")
  root.style.colorScheme = theme
}

export const applyDensity = (density: Density): void => {
  document.documentElement.dataset["density"] = density
}

/** Relative luminance of a `#rrggbb` colour; used to pick a readable foreground. */
export const isLightColor = (hex: string): boolean => {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (match === null) return false
  const value = Number.parseInt(match[1] ?? "000000", 16)
  const channel = (shift: number) => {
    const c = ((value >> shift) & 0xff) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  const luminance = 0.2126 * channel(16) + 0.7152 * channel(8) + 0.0722 * channel(0)
  return luminance > 0.4
}

/** Sets the workspace accent on <html>; the stylesheet default is used when `hex` is absent. */
export const applyAccent = (hex: string | undefined): void => {
  const root = document.documentElement
  if (hex === undefined || !/^#[0-9a-f]{6}$/i.test(hex)) {
    root.style.removeProperty("--workspace-accent")
    root.style.removeProperty("--workspace-accent-foreground")
    return
  }
  root.style.setProperty("--workspace-accent", hex)
  root.style.setProperty("--workspace-accent-foreground", isLightColor(hex) ? "#111111" : "#ffffff")
}
