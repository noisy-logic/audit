/** Closing waits for what the test host itself still writes, whatever the test did last. */
import { expect, test } from "bun:test"
import type { ComponentManifest } from "../src/manifest.ts"
import { createTestHost, member } from "../src/testing.ts"

const manifest: ComponentManifest = {
  manifestVersion: 2,
  id: "brief",
  name: "Brief",
  version: "1.0.0",
  description: "Closes at once",
  engines: { audit: "*" },
  permissions: [],
}

test("a host closed right after people were added leaves no failed write behind", async () => {
  const failures: Array<unknown> = []
  const note = (reason: unknown) => void failures.push(reason)
  process.on("unhandledRejection", note)
  try {
    const host = await createTestHost({ manifest })
    for (let index = 0; index < 20; index++) host.people.add(member(`Person ${index}`))
    await host.close()
    // Rejections nobody handles are reported a turn later.
    await Bun.sleep(20)
    expect(failures).toEqual([])
  } finally {
    process.off("unhandledRejection", note)
  }
})
