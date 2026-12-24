import { useLingui } from "@lingui/react/macro"
import { Button } from "@audit/ui/button.tsx"
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@audit/ui/command.tsx"
import { Input } from "@audit/ui/input.tsx"
import { Popover, PopoverContent, PopoverTrigger } from "@audit/ui/popover.tsx"
import { Check, ChevronLeft, ListFilter, X, type LucideIcon } from "lucide-react"
import { useEffect, useRef, useState, type ReactNode } from "react"

export interface FilterDefinition {
  readonly id: string
  readonly label: string
  readonly icon?: LucideIcon
  /** The active value as people read it, e.g. "Ana Souza". Undefined when the filter is off. */
  readonly value: string | undefined
  /** The control that sets the value; `close` closes the popup around it. */
  readonly editor: (close: () => void) => ReactNode
  readonly onClear: () => void
}

export interface FilterBarProps {
  /** Names the group, e.g. "Task filters". */
  readonly label: string
  readonly search?: {
    readonly label: string
    readonly value: string
    /** Called 300 ms after typing stops, trimmed. */
    readonly onChange: (value: string) => void
  }
  readonly filters: ReadonlyArray<FilterDefinition>
  /** Clears every filter and the search at once. */
  readonly onClear: () => void
  /** View switches and page actions, at the end of the row. */
  readonly actions?: ReactNode
}

const SEARCH_DELAY = 300

function SearchInput({ label, value, onChange }: NonNullable<FilterBarProps["search"]>) {
  const [text, setText] = useState(value)
  const [synced, setSynced] = useState(value)
  // A value set from outside (clear, back button, saved view) replaces what was typed.
  if (synced !== value) {
    setSynced(value)
    if (text.trim() !== value) setText(value)
  }
  useEffect(() => {
    const next = text.trim()
    if (next === value) return
    const timer = window.setTimeout(() => onChange(next), SEARCH_DELAY)
    return () => window.clearTimeout(timer)
  }, [text, value, onChange])
  return (
    <Input
      type="search"
      value={text}
      onChange={(event) => setText(event.target.value)}
      placeholder={label}
      aria-label={label}
      // Never narrower than its placeholder in any language; the row wraps instead.
      className="min-w-44 flex-[1_1_11rem] sm:max-w-64"
    />
  )
}

/** Picks a filter, then shows its editor in the same popup, so focus never leaves it. */
function AddFilter({ filters }: { readonly filters: ReadonlyArray<FilterDefinition> }) {
  const { t } = useLingui()
  const [open, setOpen] = useState(false)
  const [pickedId, setPickedId] = useState<string>()
  const picked = filters.find((filter) => filter.id === pickedId)
  const editorRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (pickedId === undefined) return
    editorRef.current?.querySelector<HTMLElement>("input, [role=radio], button")?.focus()
  }, [pickedId])

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) setPickedId(undefined)
      }}
    >
      <PopoverTrigger render={<Button variant="outline" />}>
        <ListFilter aria-hidden="true" />
        {t`Filter`}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-0" aria-label={t`Add a filter`}>
        {picked === undefined ? (
          <Command label={t`Add a filter`}>
            <CommandInput placeholder={t`Filter by…`} aria-label={t`Filter by`} />
            <CommandList>
              <CommandEmpty>{t`No matches.`}</CommandEmpty>
              {filters.map(({ id, label, icon: Icon }) => (
                <CommandItem key={id} value={label} onSelect={() => setPickedId(id)}>
                  {Icon !== undefined && (
                    <Icon aria-hidden="true" className="size-4 text-fg-muted" />
                  )}
                  {label}
                </CommandItem>
              ))}
            </CommandList>
          </Command>
        ) : (
          <>
            <div className="flex items-center gap-1 border-b border-hairline p-1">
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t`Back to all filters`}
                onClick={() => setPickedId(undefined)}
              >
                <ChevronLeft aria-hidden="true" />
              </Button>
              <span className="text-sm font-medium">{picked.label}</span>
            </div>
            <div ref={editorRef}>{picked.editor(() => setOpen(false))}</div>
          </>
        )}
      </PopoverContent>
    </Popover>
  )
}

function ActiveFilter({
  filter,
  onRemoved,
}: {
  readonly filter: FilterDefinition
  readonly onRemoved: () => void
}) {
  const { t } = useLingui()
  const [open, setOpen] = useState(false)
  const { label, value, onClear, editor } = filter
  return (
    <div className="flex max-w-full min-w-0 items-center rounded-md border border-line bg-surface text-sm">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={<Button variant="ghost" size="sm" className="min-w-0 rounded-e-none" />}
        >
          <span className="text-fg-muted">{label}</span>
          <span className="truncate font-medium">{value}</span>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-64 p-0" aria-label={label}>
          {editor(() => setOpen(false))}
        </PopoverContent>
      </Popover>
      <Button
        variant="ghost"
        size="icon-sm"
        className="rounded-s-none border-s-hairline"
        aria-label={t`Remove filter: ${label}`}
        onClick={() => {
          onClear()
          onRemoved()
        }}
      >
        <X aria-hidden="true" />
      </Button>
    </div>
  )
}

/**
 * The one filter row for every list: search, a "Filter" button that adds a filter, and each
 * active filter as a chip that can be changed or removed. Filters that are off take no space.
 */
export function FilterBar({ label, search, filters, onClear, actions }: FilterBarProps) {
  const { t } = useLingui()
  const rowRef = useRef<HTMLFieldSetElement>(null)
  const active = filters.filter((filter) => filter.value !== undefined)
  const inactive = filters.filter((filter) => filter.value === undefined)
  // A removed chip takes its focused button with it: focus goes to the row, not to the page.
  const keepFocus = () => rowRef.current?.focus()
  return (
    <fieldset ref={rowRef} aria-label={label} tabIndex={-1} className="mb-4 min-w-0 outline-none">
      <div className="flex flex-wrap items-center gap-2">
        {search !== undefined && <SearchInput {...search} />}
        {inactive.length > 0 && <AddFilter filters={inactive} />}
        {actions !== undefined && (
          <div className="ms-auto flex flex-wrap items-center gap-2">{actions}</div>
        )}
      </div>
      {active.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {active.map((filter) => (
            <ActiveFilter key={filter.id} filter={filter} onRemoved={keepFocus} />
          ))}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              onClear()
              keepFocus()
            }}
          >
            {t`Clear filters`}
          </Button>
        </div>
      )}
    </fieldset>
  )
}

export interface FilterOption {
  readonly value: string
  readonly label: string
  /** An avatar, a colour dot or an icon before the label. */
  readonly media?: ReactNode
}

/** The editor for a filter with fixed choices: a searchable list where picking one closes it. */
export function FilterOptions({
  label,
  options,
  value,
  onPick,
}: {
  readonly label: string
  readonly options: ReadonlyArray<FilterOption>
  readonly value: string | undefined
  readonly onPick: (value: string) => void
}) {
  const { t } = useLingui()
  return (
    <Command label={label}>
      <CommandInput placeholder={label} aria-label={label} />
      <CommandList>
        <CommandEmpty>{t`No matches.`}</CommandEmpty>
        {options.map((option) => (
          <CommandItem
            key={option.value}
            // Two people can share a name: the id keeps items apart, the keyword is what matches.
            value={option.value}
            keywords={[option.label]}
            onSelect={() => onPick(option.value)}
          >
            {option.media}
            <span className="min-w-0 flex-1 truncate">{option.label}</span>
            {option.value === value && (
              <>
                <Check aria-hidden="true" className="size-4" />
                <span className="sr-only">{t`Selected`}</span>
              </>
            )}
          </CommandItem>
        ))}
      </CommandList>
    </Command>
  )
}
