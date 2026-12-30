/**
 * The docs workspace's place in the top bar: "Docs", the open doc's folders, and a menu of the
 * other docs in its folder. A project's docs start with the project's crumb, as its board does:
 * "Projects / Engineering / Docs / …".
 */
import type { DocDetail } from "@audit/domain/docs/schema"
import { IconButton } from "@audit/kit/button"
import { Menu } from "@audit/kit/menu"
import { cx } from "@audit/kit/recipes.ts"
import { breadcrumbs } from "@audit/web-core/docs/folder-path"
import type { ExplorerItem } from "@audit/web-core/docs/tree"
import { t } from "@lingui/core/macro"
import { useNavigate } from "@tanstack/solid-router"
import ChevronsUpDown from "lucide-solid/icons/chevrons-up-down"
import Ellipsis from "lucide-solid/icons/ellipsis"
import { For, Show, type Accessor } from "solid-js"
import { useProject } from "../projects/project-context.tsx"
import { useProjectTopBar } from "../projects/project-top-bar.tsx"
import { useTopBar } from "../shell/top-bar.tsx"

type DocsTopBarOptions = {
  readonly home: string
  readonly projectSlug: string | null
  readonly detail: Accessor<DocDetail | undefined>
  /** The other docs in the open doc's folder. */
  readonly siblings: Accessor<ReadonlyArray<ExplorerItem>>
  readonly open: (id: string) => void
}

/** Folders shown at the trail's end; those between the first and them go under "…". */
const LAST = 2

/**
 * The open doc's folders and the menu of its neighbours, as items of the trail. A deep doc shows
 * its first folder, "…" holding the ones between, and its last two, each kept readable.
 */
const DocTrail = (props: { options: DocsTopBarOptions }) => {
  const navigate = useNavigate()
  const crumbs = () => breadcrumbs(props.options.detail()?.path ?? [], props.options.projectSlug)
  const folded = () => (crumbs().length > LAST + 2 ? crumbs().slice(1, -LAST) : [])
  const shown = () => (folded().length === 0 ? crumbs() : [crumbs()[0]!, ...crumbs().slice(-LAST)])
  const Slash = () => (
    <span aria-hidden="true" class="text-fg-placeholder">
      /
    </span>
  )
  return (
    <>
      <For each={shown()}>
        {(crumb, index) => (
          <>
            <Show when={index() === 1 && folded().length > 0}>
              <li class="flex shrink-0 items-center gap-1.5">
                <Slash />
                <Menu
                  entries={folded().map((hidden) => ({
                    label: hidden.label,
                    disabled: hidden.href === null,
                    onSelect: () => {
                      if (hidden.href !== null) void navigate({ href: hidden.href })
                    },
                  }))}
                  trigger={(trigger) => (
                    <IconButton {...trigger} label={t`More folders`} icon={Ellipsis} size="sm" />
                  )}
                />
              </li>
            </Show>
            {/* Each folder keeps about 8 characters (a shorter name all of its own), plus "/ ". */}
            <li
              class="flex min-w-0 items-center gap-1.5"
              style={{ "min-width": `${Math.min(crumb.label.length, 8) * 0.4 + 1.5}em` }}
            >
              <Slash />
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
          </>
        )}
      </For>
      <Show when={props.options.detail()}>
        <li class="flex shrink-0 items-center">
          <Menu
            entries={
              props.options.siblings().length === 0
                ? [{ label: t`No other docs here`, disabled: true, onSelect: () => {} }]
                : props.options.siblings().map((sibling) => ({
                    label: sibling.node.title,
                    onSelect: () => props.options.open(sibling.id),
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
    </>
  )
}

export const useDocsTopBar = (options: DocsTopBarOptions) => {
  const phone = {
    get title() {
      return options.detail()?.title ?? t`Docs`
    },
  }
  if (options.projectSlug !== null) {
    const project = useProject()
    useProjectTopBar({
      project,
      page: () => t`Docs`,
      path: () => "docs",
      pageHref: () => (options.detail() === undefined ? undefined : options.home),
      after: () => <DocTrail options={options} />,
    })
    return
  }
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
          <DocTrail options={options} />
        </ol>
      </nav>
    ),
    phone,
  })
}
