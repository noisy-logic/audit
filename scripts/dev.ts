// Runs the API server and the Vite dev server together. Ctrl+C stops both.
// The official components are built into `components/dist` first: the server adopts the data of
// calendar, the assistant and the graph from their packages at every start and refuses to start without them.
import { join } from "node:path"
import { buildBundledComponents, root } from "./ops-lib.ts"

const componentsDir = await buildBundledComponents(join(root, "components/dist"))
const cwds = ["apps/server", "apps/web"] as const

const children = cwds.map((cwd) =>
  Bun.spawn(["bun", "--cwd", cwd, "run", "dev"], {
    env: { ...process.env, COMPONENTS_DIR: process.env.COMPONENTS_DIR ?? componentsDir },
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  }),
)

const stop = () => {
  for (const child of children) child.kill()
}

process.on("SIGINT", stop)
process.on("SIGTERM", stop)

await Promise.race(children.map((child) => child.exited))
stop()
process.exit(1)
