import type { Me } from "@audit/domain/identity/schema"
import { applyAccent } from "@audit/kit/accent.ts"
import {
  applyTheme,
  resolveTheme,
  saveTheme,
  storedTheme,
  type ThemeMode,
} from "@audit/web-core/theme"
import { createEffect, createSignal, type Accessor } from "solid-js"
import { useSystemDark } from "../lib/reactive.ts"

const [chosen, setChosen] = createSignal<ThemeMode | undefined>(storedTheme())

/** The theme picked on this device, if any. */
export const themeChoice = chosen

/** Picks the theme on this device; it wins over the workspace default from now on. */
export const chooseTheme = (theme: ThemeMode) => {
  saveTheme(theme)
  setChosen(theme)
}

/**
 * Keeps `<html>` in the person's theme (their device's choice, else the workspace default, the
 * system's scheme for "system") and the workspace accent.
 */
export const useTheme = (me: Accessor<Me>): Accessor<ThemeMode> => {
  const systemDark = useSystemDark()
  const mode = () => chosen() ?? me().workspace.defaultTheme
  createEffect(() => applyTheme(resolveTheme(mode(), systemDark())))
  createEffect(() => applyAccent(me().workspace.accentColor))
  return mode
}
