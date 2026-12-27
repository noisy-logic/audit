import { For } from "solid-js"
import { button, card, cx, layer } from "../../src/recipes.ts"
import { GalleryPage, Specimen, State } from "../specimen.tsx"

const surfaces = [
  { name: "surface", class: "bg-surface", use: "Page, sidebar, panels, popups" },
  { name: "elevated", class: "bg-elevated", use: "Trays of cards, dialogs, palette" },
  { name: "recessed", class: "bg-recessed", use: "Segmented track" },
  { name: "tint", class: "bg-tint", use: "Hover, selected, current row" },
  { name: "fill", class: "bg-fill", use: "Inner ring of panels" },
  { name: "hairline", class: "bg-hairline", use: "Dividers inside a surface" },
  { name: "line", class: "bg-line", use: "Edges of cards and controls" },
  { name: "control", class: "bg-control", use: "Field ring, 3:1" },
]

const inks = [
  { name: "fg-strong", class: "text-fg-strong", use: "Titles, values" },
  { name: "fg", class: "text-fg", use: "Content" },
  { name: "fg-subtle", class: "text-fg-subtle", use: "Labels, descriptions" },
  { name: "fg-placeholder", class: "text-fg-placeholder", use: "Placeholders only" },
  { name: "link", class: "text-link", use: "Links" },
  { name: "danger", class: "text-danger", use: "Errors, destructive" },
  { name: "success", class: "text-success", use: "Success" },
  { name: "warning", class: "text-warning", use: "Warnings" },
  { name: "info", class: "text-info", use: "Information" },
]

const accents = [
  { name: "accent", class: "bg-accent" },
  { name: "checked", class: "bg-checked" },
  { name: "danger-tint", class: "bg-danger-tint" },
  { name: "success-tint", class: "bg-success-tint" },
  { name: "warning-tint", class: "bg-warning-tint" },
  { name: "info-tint", class: "bg-info-tint" },
  { name: "chart-1", class: "bg-chart-1" },
  { name: "chart-2", class: "bg-chart-2" },
  { name: "chart-3", class: "bg-chart-3" },
  { name: "chart-4", class: "bg-chart-4" },
  { name: "chart-5", class: "bg-chart-5" },
]

const type = [
  {
    step: "3xl · 30/36 semibold",
    class: "text-3xl font-semibold text-fg-strong",
    sample: "Page title",
  },
  { step: "2xl · 24/32 semibold", class: "text-2xl font-semibold text-fg-strong", sample: "1,284" },
  {
    step: "xl · 20/28 semibold",
    class: "text-xl font-semibold text-fg-strong",
    sample: "Dialog title",
  },
  {
    step: "lg · 16/24 semibold",
    class: "text-lg font-semibold text-fg-strong",
    sample: "Section heading",
  },
  {
    step: "lg · 16/24 muted",
    class: "text-lg text-fg-subtle",
    sample: "Page description under the title",
  },
  { step: "base · 14/21", class: "text-base text-fg", sample: "All content, buttons and data" },
  {
    step: "sm · 13/18.6 medium",
    class: "text-sm font-medium text-fg",
    sample: "Nav rows and group labels",
  },
  { step: "sm · 13/18.6 muted", class: "text-sm text-fg-subtle", sample: "Help under a field" },
  { step: "xs · 12/16", class: "text-xs text-fg-subtle", sample: "Metadata, compact headers" },
]

const radii = [
  { name: "sm · 4 px", class: "rounded-sm", use: "xs buttons, checkbox" },
  { name: "md · 6 px", class: "rounded-md", use: "sm buttons, menu items" },
  { name: "lg · 8 px", class: "rounded-lg", use: "Buttons, fields, cards" },
  { name: "xl · 12 px", class: "rounded-xl", use: "Dialogs, toasts, empty" },
  { name: "full", class: "rounded-full", use: "Badges, avatars" },
]

export const Foundations = () => (
  <GalleryPage
    title="Foundations"
    description="The tokens every component is built from: one source in packages/kit/src/tokens.css."
  >
    <Specimen title="Surfaces and edges">
      <For each={surfaces}>
        {(swatch) => (
          <div class="flex items-center gap-3">
            <span
              class={cx("size-10 shrink-0 rounded-lg ring-1 ring-inset ring-line", swatch.class)}
            />
            <span class="min-w-0">
              <span class="block font-mono text-sm text-fg-strong">{swatch.name}</span>
              <span class="block text-sm text-fg-subtle">{swatch.use}</span>
            </span>
          </div>
        )}
      </For>
    </Specimen>
    <Specimen title="Text colours">
      <For each={inks}>
        {(ink) => (
          <p class="min-w-0">
            <span class={cx("block text-base font-medium", ink.class)}>{ink.use}</span>
            <span class="block font-mono text-sm text-fg-subtle">{ink.name}</span>
          </p>
        )}
      </For>
    </Specimen>
    <Specimen title="Accent, status tints and chart series">
      <For each={accents}>
        {(swatch) => (
          <div class="flex items-center gap-3">
            <span class={cx("size-10 shrink-0 rounded-lg", swatch.class)} />
            <span class="font-mono text-sm text-fg-strong">{swatch.name}</span>
          </div>
        )}
      </For>
    </Specimen>
    <Specimen title="Type scale" columns={1}>
      <For each={type}>
        {(step) => (
          <div class="flex flex-col gap-1 border-b border-hairline pb-4 last:border-0 last:pb-0 sm:flex-row sm:items-baseline sm:gap-6">
            <span class="w-48 shrink-0 font-mono text-xs text-fg-subtle">{step.step}</span>
            <span class={cx("min-w-0 break-words", step.class)}>{step.sample}</span>
          </div>
        )}
      </For>
    </Specimen>
    <Specimen title="Radii">
      <For each={radii}>
        {(radius) => (
          <div class="flex items-center gap-3">
            <span
              class={cx(
                "size-12 shrink-0 bg-elevated ring-1 ring-inset ring-control",
                radius.class,
              )}
            />
            <span>
              <span class="block font-mono text-sm text-fg-strong">{radius.name}</span>
              <span class="block text-sm text-fg-subtle">{radius.use}</span>
            </span>
          </div>
        )}
      </For>
    </Specimen>
    <Specimen title="Elevation">
      <State label="xs · white buttons and single cards">
        <div class={cx(card, "h-20 w-full")} />
      </State>
      <State label="lg + line ring · popups and toasts">
        <div class="h-20 w-full rounded-lg bg-surface ring-1 ring-line shadow-lg" />
      </State>
      <State label="dialog tray">
        <div class="h-20 w-full rounded-xl bg-elevated p-1.5 ring-1 ring-line shadow-dialog">
          <div class={cx(layer.panel, "h-full")} />
        </div>
      </State>
    </Specimen>
    <Specimen title="Control heights">
      <State label="20 · 26 · 36 · 40 px; 44 px under a coarse pointer" wide>
        <button type="button" class={button("secondary", "xs")}>
          Extra small
        </button>
        <button type="button" class={button("secondary", "sm")}>
          Small
        </button>
        <button type="button" class={button("secondary", "base")}>
          Base
        </button>
        <button type="button" class={button("secondary", "lg")}>
          Large
        </button>
      </State>
    </Specimen>
    <Specimen title="Motion">
      <For
        each={[
          ["Popups", "150 ms, scale 0.96 and fade from the trigger"],
          ["Dialogs", "200 ms in; out with an 8 px drop and fade"],
          ["Sidebar and side panels", "250 ms cubic-bezier(0.77, 0, 0.175, 1)"],
          ["Phone sheets", "450 ms cubic-bezier(0.32, 0.72, 0, 1)"],
          ["Hover", "Instant: no colour transitions"],
          ["Reduced motion", "Every transition and animation off"],
        ]}
      >
        {([what, how]) => (
          <p>
            <span class="block text-base font-medium text-fg">{what}</span>
            <span class="block text-sm text-fg-subtle">{how}</span>
          </p>
        )}
      </For>
    </Specimen>
  </GalleryPage>
)
