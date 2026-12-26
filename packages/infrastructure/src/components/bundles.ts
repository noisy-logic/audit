/**
 * The packages shipped with the app: `*.zip` files in COMPONENTS_DIR (`/app/components` in the
 * image). The folder may be missing; it then holds nothing.
 */
import { ComponentBundles } from "@audit/application/components/ports"
import { AppConfig } from "@audit/application/shared/config"
import { BundledFileName } from "@audit/domain/components/schema"
import { Effect, Layer, Schema } from "effect"
import { readdir } from "node:fs/promises"
import { join } from "node:path"

export const componentBundlesLayer = Layer.effect(
  ComponentBundles,
  Effect.gen(function* () {
    const config = yield* AppConfig
    const isBundle = Schema.is(BundledFileName)
    const list = () =>
      Effect.promise(() =>
        readdir(config.componentsDir, { withFileTypes: true }).then(
          (entries): ReadonlyArray<string> =>
            entries
              .filter((entry) => entry.isFile() && isBundle(entry.name))
              .map((entry) => entry.name)
              .toSorted(),
          (): ReadonlyArray<string> => [],
        ),
      )
    return ComponentBundles.of({
      list,
      // Only a name the folder lists: never a path the caller made up.
      open: (file) =>
        list().pipe(
          Effect.map((files) =>
            files.includes(file) ? Bun.file(join(config.componentsDir, file)) : undefined,
          ),
        ),
    })
  }),
)
