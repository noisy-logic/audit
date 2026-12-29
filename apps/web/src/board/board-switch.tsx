import type { ProjectId } from "@audit/domain/ids"
import { Menu, type MenuEntry } from "@audit/kit/menu"
import { boardsQuery } from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import ChevronDown from "lucide-solid/icons/chevron-down"
import Columns3 from "lucide-solid/icons/columns-3"
import { Show, type JSX } from "solid-js"
import { usePaletteCommands } from "../shell/palette.tsx"

interface BoardSwitchProps {
  projectId: ProjectId
  current: string
  onChange: (boardId: string) => void
}

/**
 * The project's boards, and whether there is more than one to switch between (and the current one
 * is among them: a board the reader cannot see offers no switch).
 */
const useBoards = (props: BoardSwitchProps) => {
  const boards = useQuery(() => boardsQuery(props.projectId))
  const several = () =>
    (boards.data?.length ?? 0) > 1 && boards.data!.some((board) => board.id === props.current)
  const entries = (): MenuEntry[] => [
    {
      type: "radio",
      value: props.current,
      options: (boards.data ?? []).map((board) => ({ value: board.id, label: board.name })),
      onChange: props.onChange,
      closeOnSelect: true,
    },
  ]
  return { boards, several, entries }
}

/**
 * The board's own name after the project in the top bar, a menu of the project's other boards,
 * once the project has more than one; the palette offers them too. Loaded apart: most projects
 * have one board, and the board's page pays only for asking.
 */
const BoardSwitch = (props: BoardSwitchProps) => {
  const { boards, several, entries } = useBoards(props)
  usePaletteCommands(() =>
    several()
      ? (boards.data ?? [])
          .filter((board) => board.id !== props.current)
          .map((board) => ({
            id: `board:${board.id}`,
            label: t`Open the board ${board.name}`,
            icon: Columns3,
            onSelect: () => props.onChange(board.id),
          }))
      : [],
  )
  return (
    <Show when={several()}>
      <li class="flex shrink-0 items-center text-fg-placeholder" aria-hidden="true">
        /
      </li>
      <li class="flex min-w-0 items-center">
        <Menu
          entries={entries()}
          trigger={(trigger) => (
            <button
              {...trigger}
              data-board-switch=""
              type="button"
              class="flex min-w-0 items-center gap-1 rounded-md px-1 font-medium text-fg-strong hover:bg-fill pointer-coarse:min-h-11"
            >
              <span class="min-w-0 truncate" dir="auto">
                {boards.data?.find((board) => board.id === props.current)?.name}
              </span>
              <span class="sr-only">{t`Switch board`}</span>
              <ChevronDown size={14} aria-hidden="true" class="shrink-0 text-fg-subtle" />
            </button>
          )}
        />
      </li>
    </Show>
  )
}

/**
 * The phone's top bar has no trail: with several boards, the project's name opens them, the open
 * board's name small under it.
 */
export const PhoneBoardSwitch = (props: BoardSwitchProps & { title: string }) => {
  const { boards, several, entries } = useBoards(props)
  const plain = (): JSX.Element => (
    <p class="min-w-0 truncate text-base font-medium text-fg-strong">{props.title}</p>
  )
  return (
    <Show when={several()} fallback={plain()}>
      <Menu
        entries={entries()}
        trigger={(trigger) => (
          <button
            {...trigger}
            data-board-switch=""
            type="button"
            class="flex min-h-11 min-w-0 items-center gap-1 rounded-md px-1 text-start text-fg-strong hover:bg-fill"
          >
            <span class="flex min-w-0 flex-col">
              <span class="truncate text-base leading-tight font-medium">{props.title}</span>
              <span class="truncate text-xs text-fg-subtle" dir="auto">
                {boards.data?.find((board) => board.id === props.current)?.name}
              </span>
            </span>
            <span class="sr-only">{t`Switch board`}</span>
            <ChevronDown size={16} aria-hidden="true" class="shrink-0 text-fg-subtle" />
          </button>
        )}
      />
    </Show>
  )
}

export default BoardSwitch
