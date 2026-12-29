/**
 * The library as JSON Schema (`schema.gen.ts`, generated from `library.ts`): what the web checks
 * programs against and reads their positional props with, without loading zod.
 */
import { SCHEMA } from "./schema.gen.ts"

/** Whether `name` is one of the library's components (not an action, not anything else). */
export const isComponent = (name: string): boolean =>
  SCHEMA.properties !== undefined && Object.hasOwn(SCHEMA.properties, name)

/** Each component's prop names in positional order, as programs pass them. */
export const propOrder = (name: string): ReadonlyArray<string> | undefined => {
  const properties = isComponent(name) ? SCHEMA.$defs?.[name]?.properties : undefined
  return properties === undefined ? undefined : Object.keys(properties)
}
