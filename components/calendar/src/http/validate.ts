/**
 * Input checks for JSON bodies and query strings. Each check returns the typed value or throws
 * `Invalid` naming the field, which routes answer with 400.
 */

export class Invalid extends Error {
  constructor(
    readonly field: string,
    message: string,
  ) {
    super(message)
  }
}

export type Check<T> = (value: unknown, field: string) => T

/** Marks a field that may be left out; its value is then `undefined`. */
export interface Optional<T> extends Check<T | undefined> {
  readonly optional: true
}

export const optional = <T>(check: Check<T>): Optional<T> =>
  Object.assign(
    (value: unknown, field: string) => (value === undefined ? undefined : check(value, field)),
    {
      optional: true as const,
    },
  )

export const string =
  (options: {
    readonly min?: number
    readonly max: number
    readonly pattern?: RegExp
  }): Check<string> =>
  (value, field) => {
    if (typeof value !== "string") throw new Invalid(field, "must be a string")
    if (value.length < (options.min ?? 0)) throw new Invalid(field, "is too short")
    if (value.length > options.max) throw new Invalid(field, "is too long")
    if (options.pattern !== undefined && !options.pattern.test(value)) {
      throw new Invalid(field, "is not valid")
    }
    return value
  }

export const integer =
  (min: number, max: number): Check<number> =>
  (value, field) => {
    if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
      throw new Invalid(field, `must be a whole number from ${min} to ${max}`)
    }
    return value
  }

export const boolean: Check<boolean> = (value, field) => {
  if (typeof value !== "boolean") throw new Invalid(field, "must be true or false")
  return value
}

export const oneOf =
  <const T extends string>(...values: ReadonlyArray<T>): Check<T> =>
  (value, field) => {
    if (typeof value !== "string" || !(values as ReadonlyArray<string>).includes(value)) {
      throw new Invalid(field, `must be one of ${values.join(", ")}`)
    }
    return value as T
  }

export const array =
  <T>(item: Check<T>, max: number): Check<ReadonlyArray<T>> =>
  (value, field) => {
    if (!Array.isArray(value)) throw new Invalid(field, "must be a list")
    if (value.length > max) throw new Invalid(field, `has more than ${max} entries`)
    return value.map((entry, index) => item(entry, `${field}[${index}]`))
  }

type Shape = Record<string, Check<unknown>>

type Output<S extends Shape> = {
  readonly [K in keyof S as S[K] extends Optional<unknown> ? never : K]: ReturnType<S[K]>
} & {
  readonly [K in keyof S as S[K] extends Optional<unknown> ? K : never]?: Exclude<
    ReturnType<S[K]>,
    undefined
  >
}

/** An object with exactly these keys; unknown keys are refused so typos surface. */
export const object =
  <S extends Shape>(shape: S): Check<Output<S>> =>
  (value, field) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new Invalid(field, "must be an object")
    }
    const input = value as Record<string, unknown>
    for (const key of Object.keys(input)) {
      if (!(key in shape))
        throw new Invalid(field === "" ? key : `${field}.${key}`, "is not expected")
    }
    const out: Record<string, unknown> = {}
    for (const [key, check] of Object.entries(shape)) {
      const checked = check(input[key], field === "" ? key : `${field}.${key}`)
      if (checked !== undefined) out[key] = checked
    }
    return out as Output<S>
  }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const uuid: Check<string> = (value, field) => {
  if (typeof value !== "string" || !UUID.test(value)) throw new Invalid(field, "must be an id")
  return value.toLowerCase()
}

/** Whether a path or query value is an id; anything else cannot name a row. */
export const isUuid = (value: string | undefined | null): value is string =>
  value !== undefined && value !== null && UUID.test(value)

/** `null` or what `check` accepts. */
export const nullable =
  <T>(check: Check<T>): Check<T | null> =>
  (value, field) =>
    value === null ? null : check(value, field)

/** An instant, as ISO 8601 text (`2026-03-01T09:00:00.000Z`). */
export const instant: Check<Date> = (value, field) => {
  if (typeof value !== "string" || value.length > 40) throw new Invalid(field, "must be a date")
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) throw new Invalid(field, "is not a valid date")
  return date
}

/** Rich text in the editor's JSON: an object of `type` "doc"; core checks the rest as it stores it. */
export const richDoc: Check<unknown> = (value, field) => {
  if (typeof value !== "object" || value === null || (value as { type?: unknown }).type !== "doc") {
    throw new Invalid(field, "must be a document")
  }
  return value
}
