/**
 * Runtime stand-in for `@lingui/react/macro` under `bun test`, where the compile-time macro does
 * not run. Messages render as their source text, which is the English catalog.
 */
import { t } from "@audit/web-core/test/lingui-macro"

export { plural, t } from "@audit/web-core/test/lingui-macro"

export const useLingui = () => ({ t, i18n: { locale: "en" } })

export const Trans = ({ children }: { readonly children?: unknown }) => children

export const Plural = ({
  value,
  one,
  other,
}: {
  readonly value: number
  readonly one: unknown
  readonly other: unknown
}) => (value === 1 ? one : other)
