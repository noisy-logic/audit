import ArrowLeft from "lucide-solid/icons/arrow-left"
import { iconButton } from "@audit/kit/recipes.ts"
import { t } from "@lingui/core/macro"
import { createContext, createSignal, onCleanup, Show, useContext, type JSX } from "solid-js"

/** What the open page puts in the top bar. */
export interface TopBarContent {
  /** The object breadcrumb ("Projects / Engineering"); directory pages have none. */
  readonly crumbs?: () => JSX.Element
  /** The page's actions at the end of the bar. */
  readonly actions?: () => JSX.Element
  /**
   * On phones the breadcrumb gives way to Back and the object's name. Give `title` and `back` as
   * getters when they come from the page's data, so they follow it (a task loading, a rename).
   */
  readonly phone?: {
    readonly title: string
    readonly back?: { readonly label: string; readonly href: string }
    /** Drawn in place of `title` when it does more than name (a menu of the object's siblings). */
    readonly titleSlot?: () => JSX.Element
  }
}

interface Slot {
  readonly content: () => TopBarContent | undefined
  readonly set: (content: TopBarContent | undefined) => symbol
  readonly clear: (token: symbol) => void
}

const TopBarContext = createContext<Slot>()

export const createTopBarSlot = (): Slot => {
  const [content, setContent] = createSignal<TopBarContent>()
  let owner: symbol | undefined
  return {
    content,
    set: (next) => {
      owner = Symbol()
      setContent(next)
      return owner
    },
    // A page leaving after the next one arrived must not take the next one's content with it.
    clear: (token) => {
      if (owner !== token) return
      owner = undefined
      setContent(undefined)
    },
  }
}

export const TopBarProvider = (props: { slot: Slot; children: JSX.Element }) => (
  <TopBarContext.Provider value={props.slot}>{props.children}</TopBarContext.Provider>
)

/** Puts the page's breadcrumb and actions in the top bar for as long as the page is open. */
export const useTopBar = (content: TopBarContent) => {
  const slot = useContext(TopBarContext)
  if (slot === undefined) return
  const token = slot.set(content)
  onCleanup(() => slot.clear(token))
}

/**
 * The 58 px bar above the page: the object breadcrumb with its switcher and star, the page's
 * actions, and the person's menu. Its start lines up with the page content.
 */
export const TopBar = (props: { slot: Slot; end: JSX.Element }) => {
  const content = () => props.slot.content()
  return (
    <header class="flex h-14.5 shrink-0 items-center gap-2 border-b border-line ps-4 pe-3 md:ps-8 lg:ps-10 short:h-11">
      <div class="flex min-w-0 flex-1 items-center gap-2 max-md:hidden">
        {content()?.crumbs?.()}
      </div>
      <div class="flex min-w-0 flex-1 items-center gap-1 md:hidden">
        <Show when={content()?.phone?.back}>
          {(back) => (
            <a
              href={back().href}
              class={iconButton("ghost", "base")}
              aria-label={t`Back to ${back().label}`}
            >
              <ArrowLeft size={16} aria-hidden="true" />
            </a>
          )}
        </Show>
        <Show
          when={content()?.phone?.titleSlot}
          fallback={
            <p class="min-w-0 truncate text-base font-medium text-fg-strong">
              {content()?.phone?.title}
            </p>
          }
        >
          {(slot) => slot()()}
        </Show>
      </div>
      <div class="flex shrink-0 items-center gap-2">
        {content()?.actions?.()}
        {props.end}
      </div>
    </header>
  )
}
