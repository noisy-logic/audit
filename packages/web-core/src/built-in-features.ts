/**
 * The built-in features the interface runs: calendar, the graph and the assistant. Each declares
 * its web half in one place (`calendar/feature.ts`, `graph/feature.ts`, `ai-feature.ts`); this is
 * the one file that lists them (the dependency-rule test). A feature that becomes a component
 * leaves this list, and its interface registers the same declaration at run time.
 */
import { assistantWebFeature } from "./ai-feature.ts"
import { calendarWebFeature } from "./calendar/feature.ts"
import { graphWebFeature } from "./graph/feature.ts"
import { registerWebFeature, type WebFeature } from "./web-features.ts"

export const BUILT_IN_FEATURES: ReadonlyArray<WebFeature> = [
  calendarWebFeature,
  graphWebFeature,
  assistantWebFeature,
]

/** Registers the built-in features at start; returns the function that removes them again. */
export const registerBuiltInFeatures = (): (() => void) => {
  const releases = BUILT_IN_FEATURES.map(registerWebFeature)
  return () => {
    for (const release of releases) release()
  }
}
