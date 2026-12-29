import { Button } from "@audit/kit/button"
import { modKey } from "@audit/web-core/platform"
import { t } from "@lingui/core/macro"
import FilePlus from "lucide-solid/icons/file-plus"
import FileText from "lucide-solid/icons/file-text"
import { Show } from "solid-js"

/**
 * The middle with no doc open, the screen's one empty state, in Mail's shape: an icon, what is
 * missing, one line on how to go on, one button. With no doc open it is the page: its title is
 * the `h1`. With no doc at all (`none`) it says so, and the Docs pane stays blank.
 */
export const EmptyPane = (props: { writable: boolean; none: boolean; onCreate: () => void }) => (
  <div class="flex flex-1 items-center justify-center px-6 py-12">
    <div class="flex max-w-sm flex-col items-center gap-3 text-center">
      <FileText size={40} stroke-width={1.25} aria-hidden="true" class="text-fg-subtle" />
      <div class="flex flex-col gap-1">
        <h1
          class="text-lg font-semibold text-fg-strong outline-none"
          tabIndex={-1}
          data-route-focus
        >
          {props.none ? t`No docs yet` : t`No doc open`}
        </h1>
        <Show
          when={!props.none}
          fallback={
            <p class="text-base text-balance text-fg-subtle">
              {props.writable
                ? t`Write the first one: notes, plans, meeting minutes.`
                : t`Docs written here will show in Docs.`}
            </p>
          }
        >
          {/* A touch screen has no keys to name. */}
          <p class="text-base text-balance text-fg-subtle pointer-coarse:hidden">
            {t`Open a doc from Docs, or find one with ${modKey()} O.`}
          </p>
          <p class="hidden text-base text-balance text-fg-subtle pointer-coarse:block">
            {t`Open a doc from Docs.`}
          </p>
        </Show>
      </div>
      <Show when={props.writable}>
        <Button variant="primary" icon={FilePlus} onClick={() => props.onCreate()}>
          {t`New doc`}
        </Button>
      </Show>
    </div>
  </div>
)
