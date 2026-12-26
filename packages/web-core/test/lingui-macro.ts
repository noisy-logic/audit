/**
 * Runtime stand-in for `@lingui/core/macro` under `bun test`, where the compile-time macro does
 * not run. Messages read as their source text, which is the English catalog.
 */
type Values = ReadonlyArray<unknown>

/** Tagged template, or a descriptor (`t({ message, context })`) whose message is the source text. */
export const t = (
  strings: TemplateStringsArray | { readonly message: string },
  ...values: Values
): string =>
  "message" in strings
    ? strings.message
    : strings.reduce((text, part, index) => text + part + String(values[index] ?? ""), "")

/** `plural` from `@lingui/core/macro`: the English form, with `#` as the number. */
export const plural = (
  value: number,
  forms: { readonly one: string; readonly other: string },
): string => (value === 1 ? forms.one : forms.other).replaceAll("#", String(value))
