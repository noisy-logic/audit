import { Button } from "@audit/kit/button"
import { t } from "@lingui/core/macro"
import CalendarDays from "lucide-solid/icons/calendar-days"
import FilePlus from "lucide-solid/icons/file-plus"
import Search from "lucide-solid/icons/search"
import { Show } from "solid-js"

/** The middle with no doc open: a new tab, as Obsidian's. */
export const EmptyPane = (props: {
  writable: boolean
  onCreate: () => void
  onSwitch: () => void
  onDaily: () => void
}) => (
  <div class="flex flex-1 items-center justify-center px-6 py-12">
    <div class="flex max-w-sm flex-col items-stretch gap-2 text-center">
      <h2 class="pb-2 text-lg font-semibold text-fg-strong">{t`No document open`}</h2>
      <Show when={props.writable}>
        <Button variant="primary" icon={FilePlus} onClick={() => props.onCreate()}>
          {t`Create new note`}
        </Button>
      </Show>
      <Button icon={Search} onClick={() => props.onSwitch()}>
        {t`Go to file`}
      </Button>
      <Button variant="ghost" icon={CalendarDays} onClick={() => props.onDaily()}>
        {t`Open today's daily note`}
      </Button>
    </div>
  </div>
)
