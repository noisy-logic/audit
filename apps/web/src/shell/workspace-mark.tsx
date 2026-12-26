import { cx } from "@audit/kit/recipes.ts"

/** The workspace's mark: our own glyph, tinted with the workspace accent. */
export const WorkspaceMark = (props: { class?: string }) => (
  <svg viewBox="0 0 64 64" aria-hidden="true" class={cx("shrink-0", props.class)}>
    <rect width="64" height="64" rx="14" class="fill-accent" />
    <path
      d="M18 40c0-9 6-16 14-16s14 7 14 16"
      fill="none"
      class="stroke-accent-fg"
      stroke-width="6"
      stroke-linecap="round"
    />
  </svg>
)
