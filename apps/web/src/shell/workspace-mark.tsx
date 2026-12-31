import { cx } from "@audit/kit/recipes.ts"
import { Show } from "solid-js"

/**
 * The workspace's mark: the logo uploaded in Branding, else our own glyph tinted with the
 * workspace accent. Decorative: the workspace's name is always beside it.
 */
export const WorkspaceMark = (props: { class?: string; logoFileId?: string | undefined }) => (
  <Show
    when={props.logoFileId}
    fallback={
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
    }
  >
    {(id) => (
      <img
        src={`/files/${id()}`}
        alt=""
        class={cx("shrink-0 rounded-md object-contain", props.class)}
      />
    )}
  </Show>
)
