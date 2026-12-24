/**
 * String literals of a program, read and rewritten without parsing it. Literals are scanned as the
 * language's lexer reads them: double-quoted with JSON escapes, or single-quoted with `\'`, `\\`,
 * `\n` and `\t`. A rewritten literal is written back with JSON escaping, which reads the same.
 */

interface Literal {
  readonly start: number
  readonly end: number
  /** Undefined for a literal that never closes or that JSON cannot read. */
  readonly value: string | undefined
}

const SINGLE_ESCAPES: Readonly<Record<string, string>> = { n: "\n", t: "\t" }

const doubleQuoted = (program: string, start: number): Literal => {
  let index = start + 1
  while (index < program.length) {
    const char = program[index]
    if (char === "\\") index += 2
    else if (char === '"') {
      const end = index + 1
      try {
        const value: unknown = JSON.parse(program.slice(start, end))
        return { start, end, value: typeof value === "string" ? value : undefined }
      } catch {
        return { start, end, value: undefined }
      }
    } else index++
  }
  return { start, end: program.length, value: undefined }
}

const singleQuoted = (program: string, start: number): Literal => {
  let index = start + 1
  let value = ""
  while (index < program.length) {
    const char = program[index]!
    if (char === "\\") {
      const escaped = program[index + 1]
      if (escaped !== undefined) value += SINGLE_ESCAPES[escaped] ?? escaped
      index += 2
    } else if (char === "'") return { start, end: index + 1, value }
    else {
      value += char
      index++
    }
  }
  return { start, end: program.length, value: undefined }
}

const literalsOf = (program: string): ReadonlyArray<Literal> => {
  const literals: Array<Literal> = []
  let index = 0
  while (index < program.length) {
    const char = program[index]
    if (char !== '"' && char !== "'") {
      index++
      continue
    }
    const literal = char === '"' ? doubleQuoted(program, index) : singleQuoted(program, index)
    literals.push(literal)
    index = literal.end
  }
  return literals
}

/** Every string literal's value, in order. Literals that never close are skipped. */
export const stringLiterals = (program: string): ReadonlyArray<string> =>
  literalsOf(program).flatMap((literal) => (literal.value === undefined ? [] : [literal.value]))

/** The program with each literal `replace` returns a new value for rewritten. */
export const replaceStringLiterals = (
  program: string,
  replace: (value: string) => string | undefined,
): string => {
  let result = ""
  let copied = 0
  for (const literal of literalsOf(program)) {
    const next = literal.value === undefined ? undefined : replace(literal.value)
    if (next === undefined) continue
    result += program.slice(copied, literal.start) + JSON.stringify(next)
    copied = literal.end
  }
  return result + program.slice(copied)
}
