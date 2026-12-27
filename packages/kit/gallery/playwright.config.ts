import { defineConfig } from "@playwright/test"

// The gallery's browser checks (`bun run gallery:check` in packages/kit): axe in both themes,
// visible focus, 320 px reflow and touch targets. Set KIT_SHOTS to a directory to also save
// full-page screenshots at 1440 and 375 px in both themes.
const launchOptions =
  process.env.PW_CHROMIUM === undefined || process.env.PW_CHROMIUM === ""
    ? {}
    : { executablePath: process.env.PW_CHROMIUM }

export default defineConfig({
  testDir: ".",
  testMatch: "*.e2e.ts",
  fullyParallel: true,
  forbidOnly: process.env.CI !== undefined,
  reporter: "list",
  timeout: 120_000,
  use: { baseURL: "http://127.0.0.1:5180", launchOptions },
  webServer: {
    command: "bunx --bun vite --config gallery/vite.config.ts --host 127.0.0.1",
    cwd: `${import.meta.dirname}/..`,
    url: "http://127.0.0.1:5180",
    reuseExistingServer: true,
  },
})
