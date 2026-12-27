/**
 * End-to-end specs whose screens the interface does not have yet. The interface is being rebuilt
 * (see `docs/decisions/0005-interface-rebuild.md`): every spec here describes how a screen must
 * behave, by roles, names and labels, and waits for the screen that makes it pass. The Playwright
 * config leaves them out; `pending.test.ts` fails when a listed spec does not exist.
 *
 * Remove a spec from the list in the change that brings its screen. The list is empty once the
 * last screen of the rebuild is in, and then goes with its test.
 */
export const PENDING_SPECS: ReadonlyArray<string> = [
  "a11y.e2e.ts",
  "admin-read.e2e.ts",
  "ai-generative.e2e.ts",
  "ai.e2e.ts",
  "audit.e2e.ts",
  "blocks.e2e.ts",
  "board.e2e.ts",
  "calendar.e2e.ts",
  "chat.e2e.ts",
  "components.e2e.ts",
  "context-menu.e2e.ts",
  "cross-references.e2e.ts",
  "daily-notes.e2e.ts",
  "docs-perf.e2e.ts",
  "docs-split.e2e.ts",
  "docs-tabs.e2e.ts",
  "docs.e2e.ts",
  "embeds.e2e.ts",
  "everyday-flows.e2e.ts",
  "focus-visible.e2e.ts",
  "graph-perf.e2e.ts",
  "graph.e2e.ts",
  "invite.e2e.ts",
  "links.e2e.ts",
  "live-preview.e2e.ts",
  "mail.e2e.ts",
  "markdown.e2e.ts",
  "mentions.e2e.ts",
  "offline.e2e.ts",
  "quick-switcher.e2e.ts",
  "reference-matrix.e2e.ts",
  "setup.e2e.ts",
  "shell.e2e.ts",
  "signup.e2e.ts",
  "source-mode.e2e.ts",
  "tags.e2e.ts",
  "vault.e2e.ts",
]
