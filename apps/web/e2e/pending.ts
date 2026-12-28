/**
 * End-to-end specs whose screens the interface does not have yet. The interface is being rebuilt
 * (see `docs/decisions/0005-interface-rebuild.md`): every spec here describes how a screen must
 * behave, by roles, names and labels, and waits for the screen that makes it pass. The Playwright
 * config leaves them out; `pending.test.ts` fails when a listed spec does not exist.
 *
 * Remove a spec from the list in the change that brings its screen. The list is empty once the
 * last screen of the rebuild is in, and then goes with its test.
 */
export const PENDING_SPECS: ReadonlyArray<string> = ["ai-generative.e2e.ts", "ai.e2e.ts"]
