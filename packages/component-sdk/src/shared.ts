/**
 * How a component's stylesheet is scoped (see `scopeStylesheet` in `build.ts`). Plain data, for
 * the interface that wraps what a component renders too.
 */

/** Tailwind prefix of a component's own utility classes (`x:flex`, `x:md:p-4`). */
export const COMPONENT_CLASS_PREFIX = "x"

/** The attribute on the element that wraps everything a component renders. */
export const COMPONENT_SCOPE_ATTRIBUTE = "data-audit-component"

/** The cascade layer of every component stylesheet; it comes after the app's own layers. */
export const COMPONENT_STYLE_LAYER = "audit-components"
