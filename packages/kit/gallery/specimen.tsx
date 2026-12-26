import type { JSX } from "solid-js"
import { LayerCard } from "../src/card.tsx"
import { PageHeader } from "../src/page.tsx"
import { cx, page } from "../src/recipes.ts"

/** One gallery page: the directory layout the app uses, so the gallery is also a page sample. */
export const GalleryPage = (props: {
  title: string
  description: string
  children: JSX.Element
}) => (
  <div class={cx(page.frame, page.directory)}>
    <PageHeader title={props.title} description={props.description} />
    <div class="mt-8 flex flex-col gap-6">{props.children}</div>
  </div>
)

const grids = {
  1: "grid-cols-1",
  2: "grid-cols-1 lg:grid-cols-2",
  3: "grid-cols-1 sm:grid-cols-2 xl:grid-cols-3",
}

/** A component with its states side by side. */
export const Specimen = (props: {
  title: string
  note?: string
  children: JSX.Element
  columns?: 1 | 2 | 3
}) => (
  <LayerCard
    title={props.title}
    action={props.note ? <span class="text-sm font-normal">{props.note}</span> : undefined}
  >
    <div class={cx("grid gap-x-8 gap-y-6", grids[props.columns ?? 3])}>{props.children}</div>
  </LayerCard>
)

/** One state of a component, captioned; `stack` lays its content in a full-width column. */
export const State = (props: {
  label: string
  children: JSX.Element
  wide?: boolean
  stack?: boolean
  only?: "phone" | "desktop"
}) => (
  <div
    class={cx(
      "flex min-w-0 flex-col gap-2",
      props.wide && "sm:col-span-2 xl:col-span-3",
      props.only === "phone" && "md:hidden",
      props.only === "desktop" && "max-md:hidden",
    )}
  >
    <p class="text-xs font-medium text-fg-subtle">{props.label}</p>
    <div
      class={
        props.stack ? "flex min-w-0 flex-col gap-3" : "flex min-w-0 flex-wrap items-center gap-3"
      }
    >
      {props.children}
    </div>
  </div>
)
