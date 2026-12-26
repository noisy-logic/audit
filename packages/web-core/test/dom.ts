import { mock } from "bun:test"
import { enterDom } from "./dom-env.ts"
import { plural, t } from "./lingui-macro.ts"

// Import this file first in every test that needs the browser. Its module runs once per `bun test`
// process; the root preload (scripts/test-dom-scope.ts) installs the DOM again for each file that
// imports a `test/dom.ts` and takes it away for every other file, so server tests keep Bun's own
// globals.
enterDom()

mock.module("@lingui/core/macro", () => ({ t, plural }))
