/* oxlint-disable jsx-a11y/prefer-tag-over-role, jsx-a11y/interactive-supports-focus -- a combobox popup: focus stays in the input (aria-activedescendant), and <datalist> cannot show names */
/** A recipient field: addresses as removable chips, typed or pasted, with suggestions. */
import { useHost } from "@audit/component-sdk/web"
import { useQuery } from "@tanstack/react-query"
import { X } from "lucide-react"
import { type KeyboardEvent, useEffect, useId, useState } from "react"
import { keys, request } from "./api.ts"
import { fullAddress, nameOf, parseAddresses } from "./format.ts"
import { useT } from "./i18n.ts"
import type { Mailbox } from "./types.ts"

interface Contact {
  readonly name: string
  readonly address: string
}

export function RecipientField({
  label,
  value,
  onChange,
  pending,
  onPending,
  autoFocus,
}: {
  readonly label: string
  readonly value: ReadonlyArray<Mailbox>
  readonly onChange: (value: ReadonlyArray<Mailbox>) => void
  /** Text typed but not yet turned into an address. */
  readonly pending: string
  readonly onPending: (text: string) => void
  readonly autoFocus?: boolean
}) {
  const host = useHost()
  const { t } = useT()
  const id = useId()
  const [active, setActive] = useState(0)
  // Whether the person moved the highlight since typing: only then does Enter pick a suggestion
  // over a complete address they typed.
  const [moved, setMoved] = useState(false)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  useEffect(() => {
    const timer = setTimeout(() => setQuery(pending.trim()), 200)
    return () => clearTimeout(timer)
  }, [pending])
  const contacts = useQuery({
    queryKey: keys.contacts(query),
    queryFn: async () =>
      (
        await request<{ contacts: ReadonlyArray<Contact> }>(
          host,
          `/contacts?q=${encodeURIComponent(query)}&limit=8`,
        )
      ).contacts,
    enabled: query.length > 0,
    staleTime: 60_000,
  })
  // Suggestions answer the debounced query: shown only while it is still what the field holds.
  const current = query !== "" && query === pending.trim()
  const suggestions = current
    ? (contacts.data ?? []).filter(
        (contact) => !value.some((entry) => entry.address === contact.address),
      )
    : []
  const showList = open && suggestions.length > 0
  const commit = (text: string) => {
    const { mailboxes, invalid } = parseAddresses(text)
    const known = new Set(value.map((entry) => entry.address.toLowerCase()))
    onChange([...value, ...mailboxes.filter((entry) => !known.has(entry.address.toLowerCase()))])
    onPending(invalid.join(", "))
  }
  const choose = (contact: Contact) => {
    onChange([
      ...value,
      contact.name === ""
        ? { address: contact.address }
        : { name: contact.name, address: contact.address },
    ])
    onPending("")
    setOpen(false)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (showList && event.key === "ArrowDown") {
      event.preventDefault()
      setMoved(true)
      setActive((index) => Math.min(suggestions.length - 1, index + 1))
    } else if (showList && event.key === "ArrowUp") {
      event.preventDefault()
      setMoved(true)
      setActive((index) => Math.max(0, index - 1))
    } else if (
      event.key === "Enter" ||
      event.key === "," ||
      event.key === ";" ||
      event.key === "Tab"
    ) {
      const typed = parseAddresses(pending)
      const complete = typed.invalid.length === 0 && typed.mailboxes.length === 1
      const exact = complete
        ? suggestions.find(
            (contact) =>
              contact.address.toLowerCase() === typed.mailboxes[0]!.address.toLowerCase(),
          )
        : undefined
      const chosen = !showList ? undefined : moved || !complete ? suggestions[active] : exact
      if (chosen !== undefined && event.key !== ",") {
        event.preventDefault()
        choose(chosen)
      } else if (pending.trim() !== "" && event.key !== "Tab") {
        event.preventDefault()
        commit(pending)
      } else if (pending.trim() !== "") commit(pending)
    } else if (event.key === "Escape" && showList) {
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
    } else if (event.key === "Backspace" && pending === "" && value.length > 0) {
      onChange(value.slice(0, -1))
    }
  }
  return (
    <div className="x:relative x:flex x:min-h-10 x:flex-wrap x:items-center x:gap-1 x:border-b x:border-hairline x:py-1">
      <label htmlFor={id} className="x:w-12 x:shrink-0 x:text-sm x:text-fg-muted">
        {label}
      </label>
      <ul
        className="x:m-0 x:contents x:list-none x:p-0"
        aria-label={t("recipientsOf", { field: label })}
      >
        {value.map((entry) => (
          <li
            key={entry.address}
            className="x:flex x:max-w-full x:items-center x:gap-0.5 x:rounded-md x:bg-recessed x:py-0.5 x:ps-2 x:text-sm"
            title={fullAddress(entry)}
          >
            <span className="x:min-w-0 x:truncate">{nameOf(entry)}</span>
            <button
              type="button"
              aria-label={t("removeRecipient", { name: fullAddress(entry) })}
              onClick={() => onChange(value.filter((other) => other.address !== entry.address))}
              className="x:flex x:size-6 x:cursor-pointer x:items-center x:justify-center x:rounded x:text-fg-muted x:hover:bg-tint x:max-md:size-9"
            >
              <X aria-hidden="true" className="x:size-3" />
            </button>
          </li>
        ))}
      </ul>
      <input
        id={id}
        role="combobox"
        aria-expanded={showList}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={showList ? `${id}-option-${active}` : undefined}
        autoComplete="off"
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- a new message starts at its recipients
        autoFocus={autoFocus}
        value={pending}
        onChange={(event) => {
          onPending(event.target.value)
          setOpen(true)
          setActive(0)
          setMoved(false)
        }}
        onKeyDown={onKeyDown}
        onPaste={(event) => {
          const text = event.clipboardData.getData("text")
          if (/[,;\n]/.test(text)) {
            event.preventDefault()
            commit(`${pending}${text}`)
          }
        }}
        onBlur={() => {
          setOpen(false)
          if (pending.trim() !== "") commit(pending)
        }}
        className="x:h-8 x:min-w-32 x:flex-1 x:border-0 x:bg-transparent x:text-base x:text-fg x:outline-none x:max-md:h-11"
      />
      {showList && (
        <div
          id={`${id}-list`}
          role="listbox"
          aria-label={t("suggestions")}
          className="x:absolute x:inset-x-0 x:top-full x:z-20 x:m-0 x:mt-1 x:list-none x:rounded-lg x:bg-elevated x:p-1 x:shadow-popup x:ring-1 x:ring-line"
        >
          {suggestions.map((contact, index) => (
            <div
              key={contact.address}
              id={`${id}-option-${index}`}
              role="option"
              aria-selected={index === active}
              onMouseDown={(event) => {
                event.preventDefault()
                choose(contact)
              }}
              className="x:flex x:cursor-pointer x:flex-col x:rounded-md x:px-2 x:py-1.5 x:text-sm x:aria-selected:bg-tint x:max-md:min-h-11"
            >
              <span className="x:truncate x:text-fg">{contact.name || contact.address}</span>
              {contact.name !== "" && (
                <span className="x:truncate x:text-xs x:text-fg-muted">{contact.address}</span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
