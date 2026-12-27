import type { SearchHit } from "@audit/domain/search/schema"
import { formatShortDay } from "@audit/web-core/format"
import { snippetParts } from "@audit/web-core/search"
import { For, Show } from "solid-js"
import { Dynamic } from "solid-js/web"
import { typeIcon } from "./search-labels.ts"

/** A result: its title, when it changed, what and where it is, and the words found in it. */
export const HitRow = (props: {
  hit: Pick<SearchHit, "title" | "snippet" | "url" | "updatedAt"> & { type: string }
  hint: string
}) => (
  <li class="flex items-start gap-3 border-b border-hairline py-2.5">
    <Dynamic
      component={typeIcon(props.hit.type)}
      size={16}
      aria-hidden="true"
      class="mt-1 shrink-0 text-fg-subtle"
    />
    <div class="flex min-w-0 flex-1 flex-col gap-0.5">
      <span class="flex min-w-0 items-baseline gap-3">
        <a
          data-hit=""
          href={props.hit.url}
          dir="auto"
          class="min-w-0 truncate rounded-sm text-base font-medium text-fg-strong underline-offset-2 hover:underline"
        >
          {props.hit.title}
        </a>
        <time
          class="ms-auto shrink-0 text-sm text-fg-subtle tabular-nums"
          datetime={props.hit.updatedAt.toISOString()}
        >
          {formatShortDay(props.hit.updatedAt)}
        </time>
      </span>
      <Show when={props.hint !== ""}>
        <span dir="auto" class="truncate text-sm text-fg-subtle">
          {props.hint}
        </span>
      </Show>
      <Show when={props.hit.snippet !== ""}>
        <p dir="auto" class="line-clamp-2 text-sm text-fg">
          <For each={snippetParts(props.hit.snippet)}>
            {(part) =>
              part.mark ? (
                <mark class="rounded-sm bg-warning-tint px-0.5 text-fg-strong">{part.text}</mark>
              ) : (
                part.text
              )
            }
          </For>
        </p>
      </Show>
    </div>
  </li>
)
