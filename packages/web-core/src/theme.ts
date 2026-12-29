/**
 * Theme state: the person's theme on this device, the system's colour scheme, and
 * what they set on `<html>`. A device choice wins once made; until then the workspace default
 * applies. `public/theme-init.js` applies the stored theme before the first paint.
 */
import type { Readable } from "./store.ts"

export type ThemeMode = "light" | "dark" | "system"
export type ResolvedTheme = "light" | "dark"

export const THEME_MODES: ReadonlyArray<ThemeMode> = ["light", "dark", "system"]

export const THEME_STORAGE_KEY = "audit.theme"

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

export const saveTheme = (theme: ThemeMode): void => writeStorage(THEME_STORAGE_KEY, theme)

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
