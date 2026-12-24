import { mock } from "bun:test"

// Import this file first in every component test. The root preload (scripts/test-dom-scope.ts)
// installs happy-dom for each test file that imports a `test/dom.ts` and removes it for the others.
// Lingui's macros compile away in the app; under `bun test` they render their English source.
const t = (strings: TemplateStringsArray, ...values: ReadonlyArray<unknown>): string =>
  strings.reduce((text, part, index) => text + part + String(values[index] ?? ""), "")

mock.module("@lingui/react/macro", () => ({
  t,
  useLingui: () => ({ t, i18n: { locale: "en" } }),
  Trans: ({ children }: { readonly children?: unknown }) => children,
}))
