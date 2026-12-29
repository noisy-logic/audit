/**
 * The docs workspace's place in the top bar: "Docs", the open doc's folders, and a menu of the
 * other docs in its folder.
 */
import type { DocDetail } from "@audit/domain/docs/schema"
import { IconButton } from "@audit/kit/button"
import { Menu } from "@audit/kit/menu"
import { cx } from "@audit/kit/recipes.ts"
import { breadcrumbs } from "@audit/web-core/docs/folder-path"
import type { ExplorerItem } from "@audit/web-core/docs/tree"
import { t } from "@lingui/core/macro"
import ChevronsUpDown from "lucide-solid/icons/chevrons-up-down"
import { For, Show, type Accessor } from "solid-js"
import { useTopBar } from "../shell/top-bar.tsx"

export const useDocsTopBar = (options: {
  readonly home: string
  readonly projectSlug: string | null
  readonly detail: Accessor<DocDetail | undefined>
  /** The other docs in the open doc's folder. */
  readonly siblings: Accessor<ReadonlyArray<ExplorerItem>>
  readonly open: (id: string) => void
}) =>
  useTopBar({
    crumbs: () => (
      <nav aria-label={t`Breadcrumb`} class="flex min-w-0 items-center">
        <ol class="flex min-w-0 items-center gap-1.5 text-base">
          <li class="flex shrink-0 items-center">
            <a
              href={options.home}
              class={cx(
                options.detail() === undefined
                  ? "font-medium text-fg"
                  : "text-fg-subtle hover:text-fg",
              )}
              aria-current={options.detail() === undefined ? "page" : undefined}
            >
              {t`Docs`}
            </a>
          </li>
          <For each={breadcrumbs(options.detail()?.path ?? [], options.projectSlug)}>
            {(crumb) => (
              <li class="flex min-w-0 items-center gap-1.5">
                <span aria-hidden="true" class="text-fg-placeholder">
                  /
                </span>
                <Show
                  when={crumb.href}
                  fallback={
                    <span class="truncate text-fg-subtle" dir="auto">
                      {crumb.label}
                    </span>
                  }
                >
                  {(href) => (
                    <a href={href()} class="truncate text-fg-subtle hover:text-fg" dir="auto">
                      {crumb.label}
                    </a>
                  )}
                </Show>
              </li>
            )}
          </For>
          <Show when={options.detail()}>
            <li class="flex shrink-0 items-center">
              <Menu
                entries={
                  options.siblings().length === 0
                    ? [{ label: t`No other documents here`, disabled: true, onSelect: () => {} }]
                    : options.siblings().map((sibling) => ({
                        label: sibling.node.title,
                        onSelect: () => options.open(sibling.id),
                      }))
                }
                trigger={(trigger) => (
                  <IconButton
                    {...trigger}
                    label={t`Switch to a doc in this folder`}
                    icon={ChevronsUpDown}
                    size="sm"
                  />
                )}
              />
            </li>
          </Show>
        </ol>
      </nav>
    ),
    phone: {
      get title() {
        return options.detail()?.title ?? t`Docs`
      },
    },
  })
