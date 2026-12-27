import { Trans, useLingui } from "@lingui/react/macro"
import { Button } from "@audit/ui/button.tsx"
import { SidebarTrigger } from "@audit/ui/sidebar.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "@audit/ui/tooltip.tsx"
import { CircleQuestionMark, Search, Sparkles } from "lucide-react"
import { setAssistantOpen, useAssistantState } from "../ai/ai-store.ts"
import { openCommandPalette } from "@audit/web-core/palette/store"
import { openShortcutsHelp } from "@audit/web-core/shortcuts/help-store"
import { Breadcrumbs, MobileCrumb } from "./breadcrumbs.tsx"

/**
 * The 48 px top bar. Left: the sidebar toggle and the `type · object` breadcrumbs (phones: Back
 * and the object name). Right: search on phones (the sidebar has it from 768 px), the assistant,
 * and help with the keyboard shortcuts.
 */
export function AppHeader() {
  const { t } = useLingui()
  const assistantOpen = useAssistantState().open
  const helpLabel = t`Help and keyboard shortcuts`
  return (
    <header className="sticky top-0 z-30 flex h-12 shrink-0 items-center gap-2 border-b border-hairline bg-canvas px-2 md:px-3">
      <SidebarTrigger className="hidden md:inline-flex" />
      <Breadcrumbs className="hidden md:block" />
      <MobileCrumb className="flex-1 md:hidden" />
      <div className="ms-auto flex shrink-0 items-center gap-1">
        <Button
          variant="ghost"
          size="icon"
          className="md:hidden"
          aria-label={t`Search`}
          aria-keyshortcuts="Control+K Meta+K /"
          onClick={() => openCommandPalette()}
        >
          <Search aria-hidden="true" />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="max-md:size-11 max-md:px-0"
          data-assistant-toggle=""
          aria-controls="assistant-panel"
          aria-expanded={assistantOpen}
          onClick={() => setAssistantOpen(!assistantOpen)}
        >
          <Sparkles aria-hidden="true" className="size-4" />
          <span className="max-md:sr-only">
            <Trans>Assistant</Trans>
          </span>
        </Button>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                className="max-md:size-11"
                aria-label={helpLabel}
                aria-haspopup="dialog"
                aria-keyshortcuts="?"
                onClick={openShortcutsHelp}
              />
            }
          >
            <CircleQuestionMark aria-hidden="true" />
          </TooltipTrigger>
          <TooltipContent side="bottom">{helpLabel}</TooltipContent>
        </Tooltip>
      </div>
    </header>
  )
}
