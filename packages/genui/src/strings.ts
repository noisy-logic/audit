/**
 * String literals of a program, read and rewritten without parsing it: a literal is a double-quoted
 * run with backslash escapes, as the language writes strings, and JSON escaping writes one back.
 */
const LITERAL = /"(?:[^"\\\n]|\\.)*"/g

const decode = (literal: string): string | undefined => {
  try {
    const value: unknown = JSON.parse(literal)
    return typeof value === "string" ? value : undefined
  } catch {
    return undefined
  }
}

/** Every string literal's value, in order. Literals JSON cannot read are skipped. */
export const stringLiterals = (program: string): ReadonlyArray<string> =>
  [...program.matchAll(LITERAL)].flatMap((match) => {
    const value = decode(match[0])
    return value === undefined ? [] : [value]
  })

/** The program with each literal `replace` returns a new value for rewritten. */
export const replaceStringLiterals = (
  program: string,
  replace: (value: string) => string | undefined,
): string =>
  program.replace(LITERAL, (literal) => {
    const value = decode(literal)
    const next = value === undefined ? undefined : replace(value)
    return next === undefined ? literal : JSON.stringify(next)
  })
