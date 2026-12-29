/**
 * The places core screens offer installed components, each a Solid component a screen drops in
 * where the place is: side sections of a task or a doc, embeds of a component's items in docs,
 * cards of the links it recognises, its views of the docs workspace's side pane and of a project,
 * and doc blocks for the editor and the read-only text (`createComponentBlockHost`). Each draws nothing while no component
 * fills it, so a screen never names a component.
 */
import type { EmbedProps, LinkCardProps, ProjectViewProps } from "@audit/component-sdk/web"
import {
  parseBlockLanguage,
  type ComponentBlockHost,
  type DocBlockMount,
} from "@audit/web-core/editor/component-host"
import { componentHref, localized } from "@audit/web-core/extensions/text"
import { mountSlot, type SlotHandle } from "@audit/web-core/extensions/slots"
import { i18n } from "@audit/web-core/i18n"
import { createMemo, For, getOwner, type JSX } from "solid-js"
import { fromStore } from "../lib/reactive.ts"
import { ComponentSlot, createSlotOwner } from "./component-slot.tsx"
import { componentHost } from "./runtime.ts"

/** How a screen frames one section: its title, the component's page, and the slot. */
export type SectionFrame = (section: {
  readonly title: string
  /** The component's first page, which has the rest. */
  readonly more: { readonly href: string; readonly label: string } | undefined
  readonly children: JSX.Element
}) => JSX.Element

/**
 * The sections components add beside a task or a doc, or on home, each under its title; `frame`
 * draws them as the screen's own sections.
 */
export const ComponentSections = (props: {
  readonly on: "task" | "doc" | "home"
  readonly id: string
  readonly projectId: string | null
  readonly frame?: SectionFrame
}) => {
  // A component still loading has its sections listed already, from its manifest, each holding
  // its place with the slot's skeleton: what follows them (Comments) does not move down as each
  // component's code arrives.
  const states = fromStore(componentHost.states)
  const listed = createMemo(() =>
    [...states().values()].flatMap((state) =>
      state.status === "loading" || (state.status === "ready" && state.available) ? [state] : [],
    ),
  )
  // In a fixed order (by component), not the order they happened to load in: sections that
  // swap places between two visits read as a different page.
  const sections = () =>
    [...listed()]
      .sort((a, b) => a.component.id.localeCompare(b.component.id))
      .flatMap((state) =>
        (state.component.contributes.sections ?? [])
          .filter((section) => section.on === props.on)
          .map((section) => ({
            componentId: state.component.id,
            navigation: state.component.contributes.navigation ?? [],
            section,
          })),
      )
  // Rows keyed by component and section, not by the entries made again at every change of state:
  // a section that becomes ready keeps its row, and its slot swaps the skeleton for the content.
  const byKey = createMemo(
    () => new Map(sections().map((entry) => [`${entry.componentId}:${entry.section.id}`, entry])),
  )
  return (
    <For each={[...byKey().keys()]}>
      {(key) => {
        const entry = byKey().get(key)
        if (entry === undefined) return null
        const title = () => localized(entry.section.title, i18n.locale)
        const slot = (
          <ComponentSlot
            componentId={entry.componentId}
            size="sm"
            pick={(state) => state.web.sections?.[entry.section.id]}
            props={{ on: props.on, id: props.id, projectId: props.projectId }}
          />
        )
        const frame = props.frame
        if (frame === undefined)
          return (
            <section aria-label={title()} class="flex flex-col gap-2">
              {/* Inside a task or a doc, beside its Description and Comments: a heading as theirs. */}
              <h3 class="text-sm font-medium text-fg-subtle">{title()}</h3>
              {slot}
            </section>
          )
        const page = entry.navigation[0]
        return frame({
          get title() {
            return title()
          },
          get more() {
            return page === undefined
              ? undefined
              : {
                  href: componentHref(entry.componentId, page.page),
                  label: localized(page.label, i18n.locale),
                }
          },
          children: slot,
        })
      }}
    </For>
  )
}

/** The owning component of a stored item type (`<id>:<name>`), if one draws its embeds. */
const embedOwner = (type: string) => {
  const [componentId, name] = type.split(":")
  return componentId === undefined || name === undefined ? undefined : { componentId, name }
}

/** An item of a component's own type inside a doc; nothing when no component draws it. */
export const ComponentEmbed = (props: EmbedProps) => {
  const owner = () => embedOwner(props.type)
  return (
    <ComponentSlot
      componentId={owner()?.componentId ?? ""}
      size="sm"
      pick={(state) => {
        const found = owner()
        return found === undefined ? undefined : state.web.embeds?.[found.name]
      }}
      props={{ type: props.type, id: props.id }}
    />
  )
}

/** A link a component recognises, drawn as its card. */
export const ComponentLinkCard = (
  props: Omit<LinkCardProps, "key"> & { readonly componentId: string; readonly linkKey: string },
) => (
  <ComponentSlot
    componentId={props.componentId}
    size="sm"
    pick={(state) => state.web.linkCards?.[props.link]}
    props={{
      link: props.link,
      url: props.url,
      key: props.linkKey,
      view: props.view,
      variant: props.variant,
    }}
  />
)

/** A component's view of the docs workspace's side pane, by its registered id (`<id>:<view>`). */
export const ComponentSideView = (props: {
  readonly view: string
  readonly docId: string | null
  readonly projectId: string | null
}) => {
  const parts = () => props.view.split(":")
  return (
    <ComponentSlot
      componentId={parts()[0] ?? ""}
      size="sm"
      pick={(state) => state.web.sideViews?.[parts()[1] ?? ""]}
      props={{ docId: props.docId, projectId: props.projectId }}
    />
  )
}

/** A component's view of a project, under `/p/<project>/x/<id>/<view>`. */
export const ComponentProjectView = (props: {
  readonly componentId: string
  readonly view: string
  readonly projectId: string
  readonly projectSlug: string
  readonly search: string
  readonly setSearch: ProjectViewProps["setSearch"]
}) => (
  // The view fills the content area, as a board does; on a short window the page scrolls instead.
  <div class="flex min-h-0 flex-1 flex-col short:flex-none">
    <ComponentSlot
      componentId={props.componentId}
      size="lg"
      pick={(state) => state.web.projectViews?.[props.view]}
      props={{
        projectId: props.projectId,
        projectSlug: props.projectSlug,
        search: new URLSearchParams(props.search),
        setSearch: props.setSearch,
      }}
      class="flex min-h-0 flex-1 flex-col"
    />
  </div>
)

/**
 * The host of component blocks the runtime provides to the editor and the read-only text
 * (`web-core/editor/component-host`): a fenced block whose language names a ready component's
 * block type is drawn by it, under the owner of the place that mounts it, so a Solid block gets
 * the app's contexts.
 */
export const createComponentBlockHost = (): ComponentBlockHost => {
  const mounted = new Map<HTMLElement, SlotHandle<DocBlockMount>>()
  return {
    webStatus: (component) => {
      const state = componentHost.state(component.id).get()
      return state.status === "ready" ? "ready" : state.status === "failed" ? "failed" : "loading"
    },
    // The runtime loads every enabled component's entry already.
    loadWeb: () => {},
    onWebChange: (listener) => componentHost.states.subscribe(listener),
    mount: (element, block) => {
      const existing = mounted.get(element)
      if (existing !== undefined) return existing.update(block)
      const parsed = parseBlockLanguage(block.language)
      const state = parsed === null ? undefined : componentHost.state(parsed.componentId).get()
      const source =
        parsed === null || state?.status !== "ready"
          ? undefined
          : state.web.docBlocks?.[parsed.type]
      if (source === undefined || state?.status !== "ready") return
      mounted.set(
        element,
        mountSlot(source, element, block, state.context, () => {}, createSlotOwner(getOwner())),
      )
    },
    unmount: (element) => {
      mounted.get(element)?.unmount()
      mounted.delete(element)
    },
  }
}
