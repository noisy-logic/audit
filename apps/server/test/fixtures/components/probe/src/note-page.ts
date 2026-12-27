/** The probe's note page, loaded on demand: the bundle's chunk. */
import type { PageProps, Slot } from "@audit/component-sdk/web"

const notePage: Slot<PageProps> = (element, props) => {
  const from = document.createElement("p")
  const show = (next: PageProps) => {
    next.setTitle(`Note ${next.params.id ?? ""}`)
    from.textContent = next.search.get("from") === "list" ? "From list" : ""
  }
  show(props)
  element.append(from)
  return { update: show, unmount: () => from.remove() }
}

export default notePage
