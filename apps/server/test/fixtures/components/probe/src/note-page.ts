/**
 * The probe's note page, loaded on demand: the bundle's chunk. It draws the actions the app has
 * for its note as an `event` (`context.actionsFor`), every component's, as any component offers
 * others' actions on its own items.
 */
import type { OfferedAction, PageProps, Slot } from "@audit/component-sdk/web"

const notePage: Slot<PageProps> = (element, props, context) => {
  const from = document.createElement("p")
  const actions = document.createElement("div")
  actions.setAttribute("role", "group")
  actions.setAttribute("aria-label", "Actions on this note")
  let stop = () => {}
  const draw = (offered: ReadonlyArray<OfferedAction>) =>
    actions.replaceChildren(
      ...offered.map((action) => {
        const button = document.createElement("button")
        button.type = "button"
        button.textContent = action.label
        button.addEventListener("click", () => action.run())
        return button
      }),
    )
  const show = (next: PageProps) => {
    const id = next.params.id ?? ""
    next.setTitle(`Note ${id}`)
    from.textContent = next.search.get("from") === "list" ? "From list" : ""
    stop()
    const offered = context.actionsFor("event", {
      item: { kind: "probe:note", id, title: `Note ${id}` },
    })
    draw(offered.get())
    stop = offered.subscribe(() => draw(offered.get()))
  }
  show(props)
  element.append(from, actions)
  return {
    update: show,
    unmount: () => {
      stop()
      from.remove()
      actions.remove()
    },
  }
}

export default notePage
