import * as React from "react"
import {
  applyAccent,
  applyDensity,
  applyTheme,
  type Density,
  type ResolvedTheme,
  resolveTheme,
  saveDensity,
  saveTheme,
  storedDensity,
  storedTheme,
  systemDark,
  type ThemeMode,
} from "@audit/web-core/theme"

export type { Density, ResolvedTheme, ThemeMode }

interface ThemeContextValue {
  readonly theme: ThemeMode
  readonly resolvedTheme: ResolvedTheme
  readonly setTheme: (theme: ThemeMode) => void
  readonly density: Density
  readonly setDensity: (density: Density) => void
}

const ThemeContext = React.createContext<ThemeContextValue | null>(null)

export interface ThemeProviderProps {
  /** Workspace default, used until the user picks a theme on this device. */
  readonly defaultTheme?: ThemeMode
  /** Workspace accent colour (`#rrggbb`). */
  readonly accentColor?: string | undefined
  readonly defaultDensity?: Density
  readonly children: React.ReactNode
}

/** The theme state of `@audit/web-core/theme`, for the React tree. */
export const ThemeProvider = ({
  defaultTheme = "system",
  accentColor,
  defaultDensity = "comfortable",
  children,
}: ThemeProviderProps) => {
  // A device choice wins once made; until then the workspace default applies.
  const [chosenTheme, setChosenTheme] = React.useState(storedTheme)
  const [chosenDensity, setChosenDensity] = React.useState(storedDensity)
  const theme = chosenTheme ?? defaultTheme
  const density = chosenDensity ?? defaultDensity
  const dark = React.useSyncExternalStore(systemDark.subscribe, systemDark.get, () => false)
  const resolvedTheme = resolveTheme(theme, dark)

  React.useEffect(() => applyTheme(resolvedTheme), [resolvedTheme])
  React.useEffect(() => applyDensity(density), [density])
  React.useEffect(() => applyAccent(accentColor), [accentColor])

  const value = React.useMemo<ThemeContextValue>(
    () => ({
      theme,
      resolvedTheme,
      density,
      setTheme: (next) => {
        saveTheme(next)
        setChosenTheme(next)
      },
      setDensity: (next) => {
        saveDensity(next)
        setChosenDensity(next)
      },
    }),
    [theme, resolvedTheme, density],
  )

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}

export const useTheme = (): ThemeContextValue => {
  const context = React.useContext(ThemeContext)
  if (context === null) throw new Error("useTheme must be used inside <ThemeProvider>")
  return context
}
