import { useLingui } from "@lingui/react/macro"
import { useQuery } from "@tanstack/react-query"
import { PanelLeft } from "lucide-react"
import { useState } from "react"
import { Button } from "@audit/ui/button.tsx"
import { Sheet, SheetContent, SheetTitle } from "@audit/ui/sheet.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "@audit/ui/tooltip.tsx"
import { channelsQuery } from "@audit/web-core/chat/queries"
import { ChatNav } from "./chat-nav.tsx"
import { chatUnreadTotal } from "@audit/web-core/chat/model"

/**
 * Stands in for the channel list while a side pane is open on a screen narrower than `xl`.
 * The button is the way back: it opens the full list in a sheet over the conversation, and a dot
 * says when other conversations have unread messages.
 */
export function ChatListRail({ meId }: { meId: string }) {
  const { t } = useLingui()
  const [open, setOpen] = useState(false)
  const unread = chatUnreadTotal(useQuery(channelsQuery).data ?? []) > 0
  const label = unread ? t`Show channel list, unread messages` : t`Show channel list`

  return (
    <div className="flex h-full flex-col items-center py-2">
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="ghost"
              size="icon"
              className="relative"
              aria-label={label}
              aria-haspopup="dialog"
              onClick={() => setOpen(true)}
            />
          }
        >
          <PanelLeft className="size-4" aria-hidden />
          {unread ? (
            <span aria-hidden className="absolute end-1.5 top-1.5 size-2 rounded-full bg-accent" />
          ) : null}
        </TooltipTrigger>
        <TooltipContent side="right">{label}</TooltipContent>
      </Tooltip>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="left" className="w-72 gap-0 bg-elevated p-0 sm:max-w-72">
          <SheetTitle className="sr-only">{t`Channels`}</SheetTitle>
          {/* Choosing a link navigates; close the sheet so the conversation is visible again. */}
          <div
            className="flex min-h-0 flex-1 flex-col"
            onClickCapture={(event) => {
              if (event.target instanceof Element && event.target.closest("a") !== null) {
                setOpen(false)
              }
            }}
          >
            <ChatNav meId={meId} closeGutter />
          </div>
        </SheetContent>
      </Sheet>
    </div>
  )
}
