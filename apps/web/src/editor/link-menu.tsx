/**
 * The menu of the app's links in `children` that match `links`: Open, Open in new tab, Copy link,
 * by right click, long press, Shift+F10 or the menu key on a link. Anywhere else the browser's own
 * menu shows. One menu serves every link inside: the chips of a text, the rows of a list.
 */
import { ContextMenu, type MenuEntry } from "@audit/kit/menu"
import { absoluteHref, copyText } from "@audit/web-core/actions/run"
import { openHref } from "@audit/web-core/entity-links"
import { t } from "@lingui/core/macro"
import { useNavigate } from "@tanstack/solid-router"
import Copy from "lucide-solid/icons/copy"
import ExternalLink from "lucide-solid/icons/external-link"
import { createSignal, type JSX } from "solid-js"

export const LinkMenu = (props: {
  /** The links it serves, as a selector of `<a href>` elements. */
  readonly links: string
  readonly children: JSX.Element
}) => {
  const navigate = useNavigate()
  const [href, setHref] = createSignal<string | null>(null)
  const entries = (): ReadonlyArray<MenuEntry> => {
    const path = href()
    if (path === null) return []
    return [
      {
        label: t`Open`,
        icon: ExternalLink,
        onSelect: () => openHref(path, (to) => void navigate({ to })),
      },
      {
        label: t`Open in new tab`,
        icon: ExternalLink,
        onSelect: () => window.open(absoluteHref(path), "_blank", "noopener"),
      },
      { type: "separator" },
      {
        label: t`Copy link`,
        icon: Copy,
        onSelect: () => copyText(absoluteHref(path), t`Link copied`),
      },
    ]
  }
  return (
    <ContextMenu
      class="contents"
      label={t`Link actions`}
      entries={entries()}
      accepts={(target) => {
        const link = target.closest<HTMLAnchorElement>(props.links)
        if (link === null) return false
        setHref(link.getAttribute("href"))
        return true
      }}
    >
      <div
        class="contents"
        ref={(element) =>
          // Shift+F10 or the menu key away from a link (in the text being written) is not for this
          // menu: it would open empty.
          element.addEventListener("keydown", (event) => {
            const menuKey = (event.shiftKey && event.key === "F10") || event.key === "ContextMenu"
            if (
              menuKey &&
              !(event.target instanceof Element && event.target.closest(props.links) !== null)
            )
              event.stopPropagation()
          })
        }
      >
        {props.children}
      </div>
    </ContextMenu>
  )
}
