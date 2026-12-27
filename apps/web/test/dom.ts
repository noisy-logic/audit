import { mock } from "bun:test"
import "@audit/web-core/test/dom"
import { installToaster } from "../src/lib/toaster.ts"
import * as lingui from "./lingui-macro.ts"

// Import this file first in every component test: it installs the DOM and the core macro's
// stand-in (`@audit/web-core/test/dom`), the React macro's, and the toasts the app shows.
mock.module("@lingui/react/macro", () => lingui)
installToaster()
// The app keeps the first Mermaid it loads, so the stand-in must be there before any diagram is
// drawn, whichever test file runs first. After the DOM: it patches happy-dom's `Node`.
await import("./mermaid.ts")
