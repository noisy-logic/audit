/**
 * The built-in feature the interface runs: the graph. It declares its web half in one place
 * (`graph/feature.ts`); this is the one file that lists it (the dependency-rule test). A feature
 * that becomes a component leaves this list, and its interface registers the same declaration at
 * run time.
 */
import { graphWebFeature } from "./graph/feature.ts"
import { registerWebFeature, type WebFeature } from "./web-features.ts"

export const BUILT_IN_FEATURES: ReadonlyArray<WebFeature> = [graphWebFeature]

/** Registers the built-in features at start; returns the function that removes them again. */
export const registerBuiltInFeatures = (): (() => void) => {
  const releases = BUILT_IN_FEATURES.map(registerWebFeature)
  return () => {
    for (const release of releases) release()
  }
}
