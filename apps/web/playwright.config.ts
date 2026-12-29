import { defineConfig, devices } from "@playwright/test"
import { PENDING_SPECS } from "./e2e/pending.ts"

// The suite runs against a live server. `bun run e2e` (repo root) builds the web app, starts the
// server on a fresh database and sets E2E_BASE_URL; running Playwright directly needs it too.
const baseURL = process.env.E2E_BASE_URL
if (baseURL === undefined || baseURL === "") {
  throw new Error("E2E_BASE_URL is required. Run `bun run e2e` from the repository root.")
}

const launchOptions =
  process.env.PW_CHROMIUM === undefined || process.env.PW_CHROMIUM === ""
    ? {}
    : { executablePath: process.env.PW_CHROMIUM }

/** The specs that draw the graph view, which needs WebGL 2. */
const GRAPH = "graph*.e2e.ts"

/**
 * SwiftShader for WebGL 2 without a GPU. Playwright's own Chromium (CI) has its GL backend; the
 * Chromium of the nix shell (`PW_CHROMIUM`) has only its Vulkan one.
 */
const SOFTWARE_GL =
  launchOptions.executablePath === undefined
    ? ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"]
    : [
        "--enable-unsafe-swiftshader",
        "--use-angle=vulkan",
        "--enable-features=Vulkan",
        "--use-vulkan=swiftshader",
      ]

/** The main pages in Safari's and Firefox's engines; Chromium runs every other spec. */
const ENGINES = "engines.e2e.ts"

/** A browser Nix built (`flake.nix` points at it); Playwright's own elsewhere (CI). */
const built = (variable: string) => {
  const path = process.env[variable]
  return path === undefined || path === "" ? {} : { executablePath: path }
}

const signedIn = {
  ...devices["Desktop Chrome"],
  // Relative to the working directory (`apps/web`), where the runner invokes Playwright.
  storageState: "e2e/.auth/owner.json",
}

export default defineConfig({
  testDir: "./e2e",
  testMatch: "*.e2e.ts",
  // Specs whose screens the interface does not have yet (`e2e/pending.ts`).
  testIgnore: [...PENDING_SPECS],
  // One worker: specs share the owner session and the sign-in rate limit is 5 per minute per IP.
  fullyParallel: false,
  workers: 1,
  forbidOnly: process.env.CI !== undefined,
  retries: 0,
  timeout: 90_000,
  reporter: "list",
  use: {
    baseURL,
    trace: "retain-on-failure",
    launchOptions,
  },
  projects: [
    {
      // First-run setup; saves the owner session that every other spec reuses.
      name: "setup",
      testMatch: "setup.e2e.ts",
    },
    {
      name: "chromium",
      testIgnore: ["setup.e2e.ts", GRAPH, ENGINES, ...PENDING_SPECS],
      dependencies: ["setup"],
      use: signedIn,
    },
    {
      // Without a GPU (CI), SwiftShader gives the graph view (Sigma) its WebGL 2. Only here: it
      // then draws every page on the CPU, which froze other specs for up to 17 s on CI.
      name: "graph",
      testMatch: GRAPH,
      dependencies: ["setup"],
      use: {
        ...signedIn,
        launchOptions: {
          ...launchOptions,
          args: SOFTWARE_GL,
        },
      },
    },
    {
      name: "webkit",
      testMatch: ENGINES,
      dependencies: ["setup"],
      use: {
        ...devices["Desktop Safari"],
        storageState: signedIn.storageState,
        launchOptions: built("PW_WEBKIT"),
      },
    },
    {
      name: "firefox",
      testMatch: ENGINES,
      dependencies: ["setup"],
      use: {
        ...devices["Desktop Firefox"],
        storageState: signedIn.storageState,
        launchOptions: built("PW_FIREFOX"),
      },
    },
  ],
})
