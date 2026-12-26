/**
 * The mail component's test host: `@audit/component-sdk/testing`'s host with Mail's manifest and
 * migrations, so its schema, the host's rules and the manifest check are the app's.
 */
import { join } from "node:path"
import { createTestHost, member, readManifest, type TestHost } from "@audit/component-sdk/testing"

export { member, type TestHost }

const root = join(import.meta.dir, "../..")

export const makeTestHost = async (url = "https://app.example.test"): Promise<TestHost> =>
  createTestHost({
    manifest: await readManifest(root),
    migrations: join(root, "migrations"),
    url,
  })
