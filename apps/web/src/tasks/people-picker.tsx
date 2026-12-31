import type { Member } from "@audit/domain/identity/schema"
import type { UserId } from "@audit/domain/ids"
import { Avatar } from "@audit/kit/avatar"
import { SearchField } from "@audit/kit/field"
import { cx, item } from "@audit/kit/recipes.ts"
import { sessionQuery } from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import Check from "lucide-solid/icons/check"
import Minus from "lucide-solid/icons/minus"
import { createMemo, createSignal, createUniqueId, For, Show } from "solid-js"

/** The list's entry that takes everyone off, among the people's ids. */
const NOBODY = "nobody"

/**
 * The members to pick people from, a search field above them: the person first, then the active
 * members (and deactivated ones still checked). The field keeps focus: the arrows move through the
 * list, Enter checks or unchecks the one they are on (the only one left, after typing). With
 * `onNobody`, "Nobody" comes first and takes everyone off. A task's assignees and the bulk bar's
 * Assign pick with it.
 */
export const PeoplePicker = (props: {
  members: ReadonlyArray<Member>
  /** Whether a person is checked: on every task, on some of them (`mixed`), or not. */
  checked: (userId: string) => boolean | "mixed"
  onToggle: (userId: string) => void
  onNobody?: () => void
}) => {
  const id = createUniqueId()
  const session = useQuery(() => ({ ...sessionQuery, enabled: false }))
  const [query, setQuery] = createSignal("")
  const me = () => session.data?.userId
  const byId = createMemo(() => new Map(props.members.map((member) => [member.userId, member])))
  /** The entries by id, "Nobody" first: ids, so a list redrawn keeps its rows. */
  const entries = createMemo((): ReadonlyArray<string> => {
    const text = query().trim().toLowerCase()
    const people = props.members
      .filter(
        (member) =>
          (member.deactivatedAt === null || props.checked(member.userId) !== false) &&
          (text === "" || member.displayName.toLowerCase().includes(text)),
      )
      .toSorted((a, b) => Number(b.userId === me()) - Number(a.userId === me()))
      .map((member) => member.userId)
    return props.onNobody === undefined || text !== "" ? people : [NOBODY, ...people]
  })
  const pick = (entry: string) => (entry === NOBODY ? props.onNobody?.() : props.onToggle(entry))
  /** The entry the arrow keys are on; the first again whenever the search changes. */
  const [active, setActive] = createSignal(0)
  const activeEntry = () => entries()[Math.min(active(), entries().length - 1)]
  return (
    <div class="flex flex-col gap-2">
      <SearchField
        size="sm"
        value={query()}
        onValueChange={(text) => {
          setQuery(text)
          setActive(0)
        }}
        role="combobox"
        aria-expanded="true"
        aria-controls={`${id}-people`}
        aria-autocomplete="list"
        aria-activedescendant={activeEntry() === undefined ? undefined : `${id}-${activeEntry()}`}
        aria-label={t`Find a person`}
        placeholder={t`Find a person`}
        onKeyDown={(event) => {
          const count = entries().length
          if (count === 0) return
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault()
            const step = event.key === "ArrowDown" ? 1 : -1
            setActive((at) => (Math.min(at, count - 1) + step + count) % count)
            document.getElementById(`${id}-${activeEntry()}`)?.scrollIntoView({ block: "nearest" })
          } else if (event.key === "Enter" && !event.isComposing) {
            event.preventDefault()
            pick(activeEntry()!)
          }
        }}
      />
      <div
        id={`${id}-people`}
        role="listbox"
        aria-multiselectable="true"
        aria-label={t`People`}
        class="flex max-h-60 flex-col overflow-y-auto"
      >
        <For
          each={entries()}
          fallback={<p class="px-2 py-3 text-center text-sm text-fg-subtle">{t`Nobody found.`}</p>}
        >
          {(entry, index) => {
            const checked = () => (entry === NOBODY ? false : props.checked(entry))
            return (
              // Options are reached from the field (aria-activedescendant), so they take neither focus nor keys.
              // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/interactive-supports-focus
              <div
                id={`${id}-${entry}`}
                role="option"
                aria-selected={checked() === true}
                aria-checked={checked()}
                data-highlighted={activeEntry() === entry ? "" : undefined}
                class={item}
                onPointerMove={() => setActive(index())}
                // The field keeps focus, so the keys go on working after a click.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pick(entry)}
              >
                <Show
                  when={byId().get(entry as UserId)}
                  fallback={<span class="ps-6 text-fg-subtle">{t`Nobody`}</span>}
                >
                  {(member) => (
                    <>
                      <span
                        class={cx(
                          "flex size-4 shrink-0 items-center justify-center rounded-sm ring-1 ring-inset forced-colors:border",
                          checked() === false
                            ? "ring-control"
                            : "bg-checked text-checked-fg ring-checked",
                        )}
                      >
                        <Show when={checked() !== false}>
                          {checked() === true ? (
                            <Check size={12} stroke-width={3} aria-hidden="true" />
                          ) : (
                            <Minus size={12} stroke-width={3} aria-hidden="true" />
                          )}
                        </Show>
                      </span>
                      <Avatar name={member().displayName} size="xs" decorative />
                      <span class="min-w-0 truncate" dir="auto">
                        {member().displayName}
                      </span>
                      <Show when={member().userId === me()}>
                        <span class="shrink-0 text-fg-subtle">{t`(you)`}</span>
                      </Show>
                    </>
                  )}
                </Show>
              </div>
            )
          }}
        </For>
      </div>
    </div>
  )
}
