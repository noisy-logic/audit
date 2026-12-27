import { useLingui } from "@lingui/react/macro"
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react"
import { Users, X } from "lucide-react"
import { Avatar, AvatarFallback } from "@audit/ui/avatar.tsx"
import { fieldClass } from "@audit/ui/input.tsx"
import { announce } from "@audit/web-core/announce"
import { initials } from "@audit/web-core/path"

/** Matches shown at once; typing narrows the rest. */
const SHOWN = 50

export interface AttendeeOption {
  /** `user:<id>` or `team:<id>` */
  readonly key: string
  readonly label: string
  /** Second line: the email of a person, "Team" for a team. */
  readonly detail: string
  readonly team: boolean
}

/**
 * The people and teams invited to an event: the chosen ones as chips, then a search field that
 * lists the others as you type (a combobox). Arrow keys move through the matches, Enter adds one,
 * Backspace in the empty field removes the last chip and Escape closes the list.
 */
export function AttendeePicker({
  id,
  options,
  value,
  labelOf,
  responseOf,
  onChange,
}: {
  /** The field's id, for its `Label`. */
  readonly id: string
  /** Who can be invited. */
  readonly options: ReadonlyArray<AttendeeOption>
  readonly value: ReadonlyArray<string>
  /** Chip text for a chosen key that is no longer an option (a deactivated member). */
  readonly labelOf: (key: string) => string
  /** The answer of someone the event already lists, shown in their chip. */
  readonly responseOf: (key: string) => string | undefined
  readonly onChange: (next: ReadonlyArray<string>) => void
}) {
  const { t } = useLingui()
  const listId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState("")
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)

  const byKey = useMemo(() => new Map(options.map((option) => [option.key, option])), [options])
  const chosen = useMemo(() => new Set(value), [value])
  const matches = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase()
    return options.filter(
      (option) =>
        !chosen.has(option.key) &&
        (needle === "" ||
          option.label.toLocaleLowerCase().includes(needle) ||
          option.detail.toLocaleLowerCase().includes(needle)),
    )
  }, [options, chosen, query])
  const shown = matches.slice(0, SHOWN)
  const current = shown[Math.min(active, shown.length - 1)]
  const expanded = open && shown.length > 0
  const optionId = (key: string) => `${listId}-${key.replace(":", "-")}`
  const nameOf = (key: string) => byKey.get(key)?.label ?? labelOf(key)
  const activeId = expanded && current !== undefined ? optionId(current.key) : undefined
  // An opened list comes into view whole in the scrolling dialog, and the active option stays
  // in view as the arrows move it.
  const listRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (expanded) listRef.current?.scrollIntoView({ block: "nearest" })
  }, [expanded])
  useEffect(() => {
    if (activeId !== undefined)
      document.getElementById(activeId)?.scrollIntoView({ block: "nearest" })
  }, [activeId])

  const add = (option: AttendeeOption) => {
    onChange([...value, option.key])
    setQuery("")
    setActive(0)
    announce(t`${option.label} added`)
  }

  const remove = (key: string) => {
    onChange(value.filter((item) => item !== key))
    announce(t`${nameOf(key)} removed`)
    inputRef.current?.focus()
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp": {
        event.preventDefault()
        if (!open) {
          setOpen(true)
          return
        }
        const step = event.key === "ArrowDown" ? 1 : -1
        setActive(
          (index) => (Math.min(index, shown.length - 1) + step + shown.length) % shown.length,
        )
        return
      }
      case "Enter":
        // Enter picks a match; it never submits the event form from here.
        event.preventDefault()
        if (expanded && current !== undefined) add(current)
        return
      case "Escape":
        // The first Escape closes the list; the next one reaches the dialog.
        if (!expanded) return
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
        return
      case "Backspace": {
        const last = value.at(-1)
        if (query === "" && last !== undefined) remove(last)
        return
      }
    }
  }

  return (
    <div className="grid gap-2">
      {value.length > 0 && (
        <ul aria-label={t`Invited`} className="flex flex-wrap gap-1.5">
          {value.map((key) => {
            const name = nameOf(key)
            const response = responseOf(key)
            const team = byKey.get(key)?.team ?? key.startsWith("team:")
            return (
              <li
                key={key}
                className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-full bg-recessed ps-0.5 text-sm"
              >
                {team ? (
                  <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-tint">
                    <Users aria-hidden className="size-3.5" />
                  </span>
                ) : (
                  <Avatar className="size-6">
                    <AvatarFallback className="text-[10px]">{initials(name)}</AvatarFallback>
                  </Avatar>
                )}
                <span className="min-w-0 truncate">{team ? t`Team: ${name}` : name}</span>
                {response !== undefined && (
                  <span className="shrink-0 text-xs text-fg-muted">{response}</span>
                )}
                <button
                  type="button"
                  aria-label={t`Remove ${name}`}
                  onClick={() => remove(key)}
                  className="flex size-7 shrink-0 items-center justify-center rounded-full text-fg-muted outline-hidden hover:bg-tint hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
                >
                  <X aria-hidden className="size-3.5" />
                </button>
              </li>
            )
          })}
        </ul>
      )}
      <input
        ref={inputRef}
        id={id}
        type="text"
        role="combobox"
        autoComplete="off"
        aria-autocomplete="list"
        aria-expanded={expanded}
        aria-controls={listId}
        aria-activedescendant={activeId}
        placeholder={t`Add people or teams`}
        value={query}
        onChange={(event) => {
          setQuery(event.currentTarget.value)
          setActive(0)
          setOpen(true)
        }}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
        className={`${fieldClass} h-(--control-md) py-1 max-md:h-11`}
      />
      <div
        ref={listRef}
        id={listId}
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- focus stays in the search field, which a <select> cannot allow
        role="listbox"
        aria-label={t`People and teams`}
        hidden={!expanded}
        className="max-h-60 overflow-y-auto rounded-lg p-1 ring-1 ring-line"
      >
        {shown.map((option, index) => (
          <div
            key={option.key}
            id={optionId(option.key)}
            // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- focus stays in the search field, which a <select> cannot allow
            role="option"
            tabIndex={-1}
            aria-selected={index === Math.min(active, shown.length - 1)}
            // On press, not click: focus stays in the field, so the list stays open for the next.
            onMouseDown={(event) => {
              event.preventDefault()
              add(option)
            }}
            onMouseMove={() => setActive(index)}
            className="flex min-h-9 cursor-default items-center gap-2 rounded-md px-2 py-1 aria-selected:bg-tint max-md:min-h-11"
          >
            {option.team ? (
              <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-tint">
                <Users aria-hidden className="size-3.5" />
              </span>
            ) : (
              <Avatar className="size-6">
                <AvatarFallback className="text-[10px]">{initials(option.label)}</AvatarFallback>
              </Avatar>
            )}
            <span className="min-w-0 flex-1 truncate text-base">{option.label}</span>
            <span className="max-w-[45%] shrink-0 truncate text-xs text-fg-muted">
              {option.detail}
            </span>
          </div>
        ))}
      </div>
      {expanded && matches.length > shown.length && (
        <p className="text-xs text-fg-muted">
          {t`Showing ${shown.length} of ${matches.length}. Type to narrow the list.`}
        </p>
      )}
      {open && shown.length === 0 && query.trim() !== "" && (
        <p className="text-sm text-fg-muted">{t`No one matches “${query.trim()}”.`}</p>
      )}
    </div>
  )
}
