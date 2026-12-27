import { defineWeb } from "@audit/component-sdk/web"
import { solid } from "@audit/component-sdk/web/solid"
import { lazy } from "@audit/component-sdk/web"
import { GreetingBlock } from "./web/block.tsx"
import { GreetingCard } from "./web/card.tsx"
import { WorkspacePanel } from "./web/settings.tsx"

export default defineWeb({
  // The page's code downloads when the page opens.
  pages: { "/": lazy(() => import("./web/page.tsx")) },
  settings: { workspace: solid(WorkspacePanel) },
  docBlocks: { greeting: solid(GreetingBlock) },
  linkCards: { greeting: solid(GreetingCard) },
})
