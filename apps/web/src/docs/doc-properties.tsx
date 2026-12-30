/**
 * A doc's properties under its title, as Obsidian's: tags, aliases and typed values, each a row of
 * name and value, edited in place; a row adds a property by name and type. Folded to one line by
 * default when the doc has none, so a plain note stays plain. Read-only people see the values.
 */
import type { DocDetail, DocPropertyType, DocPropertyValue } from "@audit/domain/docs/schema"
import { normalizeTag } from "@audit/domain/tags/schema"
import { Badge } from "@audit/kit/badge"
import { Button } from "@audit/kit/button"
import { cx, fieldInput, iconButton, quietField, row } from "@audit/kit/recipes.ts"
import { Select } from "@audit/kit/select"
import { formatFullDateTime, relativeTime, today } from "@audit/web-core/time"
import { membersQuery } from "@audit/web-core/queries"
import {
  emptyProperty,
  propertyTags,
  PROPERTY_TYPES,
  setAliasesMutation,
  setPropertyMutation,
  bothProperties,
  reviewState,
  type PropertyEdit,
  sameProperty,
  TAGS_PROPERTY,
  validPropertyName,
} from "@audit/web-core/docs/properties"
import { docKeys } from "@audit/web-core/docs/queries"
import { tagSuggestQuery } from "@audit/web-core/tags/queries"
import { TextConflict } from "@audit/web-core/text-conflict"
import { toast } from "@audit/web-core/toast"
import { t } from "@lingui/core/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/solid-query"
import ChevronRight from "lucide-solid/icons/chevron-right"
import Lock from "lucide-solid/icons/lock"
import Plus from "lucide-solid/icons/plus"
import X from "lucide-solid/icons/x"
import { createSignal, createUniqueId, For, Match, Show, Switch } from "solid-js"
import { useTypedQuery } from "../lib/query-signal.ts"
import { type ConflictChoice, TextConflictDialog } from "../lib/text-conflict-dialog.tsx"
import { DocAccess } from "./doc-access.tsx"
import { DocReview } from "./doc-review.tsx"

const typeLabel = (type: DocPropertyType): string => {
  switch (type) {
    case "text":
      return t`Text`
    case "number":
      return t`Number`
    case "date":
      return t`Date`
    case "checkbox":
      return t`Checkbox`
    case "list":
      return t`List`
    case "link":
      return t`Link`
  }
}

/** Removable pills and a field that adds one on Enter or a comma. */
const Pills = (props: {
  label: string
  values: ReadonlyArray<string>
  prefix?: string
  readOnly: boolean
  suggestions?: ReadonlyArray<string>
  onText?: (text: string) => void
  onAdd: (text: string) => boolean
  onRemove: (value: string) => void
}) => {
  const id = createUniqueId()
  const [text, setText] = createSignal("")
  return (
    <div class={cx(row.root, "items-start")}>
      <label class={cx(row.label, "flex h-8 items-center")} for={`${id}-input`}>
        {props.label}
      </label>
      <div class="flex min-h-8 min-w-0 flex-1 flex-wrap items-center gap-1">
        <For each={props.values}>
          {(value) => (
            <Badge class="max-w-full gap-0.5 pe-1" title={`${props.prefix ?? ""}${value}`}>
              <span dir="auto" class="min-w-0 truncate">
                {props.prefix}
                {value}
              </span>
              <Show when={!props.readOnly}>
                {/* Its hit area grows past the chip (24 px, 44 on touch), not the chip with it. */}
                <button
                  type="button"
                  class="relative inline-flex size-4 shrink-0 items-center justify-center rounded-full text-fg-subtle outline-none after:absolute after:-inset-1 hover:bg-tint hover:text-fg focus-visible:ring-2 focus-visible:ring-focus pointer-coarse:after:-inset-3.5"
                  aria-label={t`Remove ${value}`}
                  onClick={() => props.onRemove(value)}
                >
                  <X size={10} aria-hidden="true" />
                </button>
              </Show>
            </Badge>
          )}
        </For>
        <Show when={!props.readOnly}>
          <input
            id={`${id}-input`}
            list={props.suggestions === undefined ? undefined : id}
            value={text()}
            dir="auto"
            placeholder={t`Add`}
            class={cx(fieldInput, "h-7 min-w-20 flex-1 text-sm pointer-coarse:min-h-11")}
            onInput={(event) => {
              setText(event.currentTarget.value)
              props.onText?.(event.currentTarget.value)
            }}
            onKeyDown={(event) => {
              if ((event.key === "Enter" || event.key === ",") && text().trim() !== "") {
                event.preventDefault()
                if (props.onAdd(text().trim())) setText("")
              }
            }}
          />
          <Show when={props.suggestions}>
            {(list) => (
              <datalist id={id}>
                <For each={list()}>{(value) => <option value={value}>{value}</option>}</For>
              </datalist>
            )}
          </Show>
        </Show>
      </div>
    </div>
  )
}

/** One typed value, edited as its type is. */
const ValueField = (props: {
  name: string
  value: DocPropertyValue
  readOnly: boolean
  onChange: (value: DocPropertyValue) => void
}) => {
  const id = createUniqueId()
  const input = cx(quietField, "h-8 min-w-0 flex-1 text-sm")
  return (
    <Switch>
      <Match when={props.value.type === "checkbox" && props.value}>
        {(value) => (
          <input
            id={id}
            type="checkbox"
            aria-label={props.name}
            checked={value().value as boolean}
            disabled={props.readOnly}
            class="size-4 accent-[var(--color-accent)]"
            onChange={(event) =>
              props.onChange({ type: "checkbox", value: event.currentTarget.checked })
            }
          />
        )}
      </Match>
      <Match when={props.value.type === "list" && props.value}>
        {(value) => (
          <span class="min-w-0 flex-1 truncate text-sm" dir="auto">
            {(value().value as ReadonlyArray<string>).join(", ")}
          </span>
        )}
      </Match>
      <Match when={props.value.type === "link"}>
        <span class="text-sm text-fg-subtle">{t`Linked item`}</span>
      </Match>
      <Match when={true}>
        <input
          aria-label={props.name}
          type={
            props.value.type === "number" ? "number" : props.value.type === "date" ? "date" : "text"
          }
          dir="auto"
          readOnly={props.readOnly}
          value={String(props.value.value)}
          class={input}
          onChange={(event) => {
            const raw = event.currentTarget.value
            if (props.value.type === "number") {
              const number = Number(raw)
              if (raw.trim() !== "" && Number.isFinite(number))
                props.onChange({ type: "number", value: number })
            } else if (props.value.type === "date") {
              if (raw !== "") props.onChange({ type: "date", value: raw })
            } else props.onChange({ type: "text", value: raw })
          }}
        />
      </Match>
    </Switch>
  )
}

/** Who created the doc and when it was last edited, as one quiet line under the properties. */
const DocOrigin = (props: { readonly doc: DocDetail }) => {
  const members = useQuery(() => ({ ...membersQuery, enabled: props.doc.createdBy !== null }))
  const author = () =>
    (members.isPending ? undefined : members.data)?.find(
      (member) => member.userId === props.doc.createdBy,
    )?.displayName
  const edited = () => props.doc.lastEditedAt
  return (
    <p class="pt-1 text-sm text-fg-subtle">
      <Show when={author()}>{(name) => t`Created by ${name()}`}</Show>
      <Show when={author() !== undefined && edited() !== null}> · </Show>
      <Show when={edited()}>
        {(at) => (
          <span title={formatFullDateTime(at())}>{t`Last edited ${relativeTime(at())}`}</span>
        )}
      </Show>
    </p>
  )
}

export const DocPropertiesPanel = (props: {
  doc: DocDetail
  canWrite: boolean
  /** Holds `access.override`: may see who can open the doc. */
  reviewer: boolean
}) => {
  const queryClient = useQueryClient()
  const setProperty = useMutation(() => setPropertyMutation(queryClient))
  const setAliases = useMutation(() => setAliasesMutation(queryClient))
  const properties = () => props.doc.properties
  const others = () =>
    Object.entries(properties()).filter(([name]) => name !== TAGS_PROPERTY) as Array<
      [string, DocPropertyValue]
    >
  const count = () => others().length + propertyTags(properties()).length + props.doc.aliases.length
  const [open, setOpen] = createSignal(count() > 0)
  const [tagText, setTagText] = createSignal("")
  const suggestions = useTypedQuery(() => ({
    ...tagSuggestQuery(tagText().replace(/^#/, "")),
    enabled: tagText().trim() !== "",
  }))

  /** A property someone else changed while it was being changed here. */
  const [conflict, setConflict] = createSignal<{
    readonly name: string
    readonly theirs: DocPropertyValue | null
    readonly mine: DocPropertyValue | null
    readonly version: number
  }>()
  const save = (edit: Omit<PropertyEdit, "docId">) =>
    setProperty.mutateAsync({ docId: props.doc.id, ...edit }).catch((error: unknown) => {
      if (error instanceof TextConflict) {
        const theirs = error.theirs as DocPropertyValue | null
        setConflict({ name: edit.name, theirs, mine: edit.value, version: error.version })
      } else toast({ tone: "error", title: t`The properties could not be saved.` })
    })
  // One save at a time, each over what the one before saved: two quick changes (a tag added with a
  // comma, then another with Enter) both started from the same version, and the second met the
  // first as someone else's edit. A change made elsewhere meanwhile is still asked about.
  let saving: Promise<unknown> = Promise.resolve()
  const put = (
    name: string,
    next: (current: DocPropertyValue | null) => DocPropertyValue | null,
  ): void => {
    saving = saving.then(() => {
      const doc = queryClient.getQueryData<DocDetail>(docKeys.doc(props.doc.id)) ?? props.doc
      const current = doc.properties[name] ?? null
      const value = next(current)
      if (sameProperty(value, current)) return
      return save({ name, value, from: { value: current, version: doc.version } })
    })
  }
  const listOf = (value: DocPropertyValue | null): ReadonlyArray<string> =>
    value?.type === "list" ? value.value : []
  const choose = (choice: ConflictChoice) => {
    const found = conflict()
    setConflict(undefined)
    if (found === undefined || choice === "theirs") return
    save({
      name: found.name,
      value: choice === "both" ? bothProperties(found.theirs, found.mine) : found.mine,
      from: { value: found.theirs, version: found.version },
    })
  }
  const valueText = (value: DocPropertyValue | null) =>
    value === null
      ? t`(removed)`
      : value.type === "list"
        ? value.value.join(", ")
        : String(value.value)
  const tags = () => propertyTags(properties())

  const [adding, setAdding] = createSignal(false)
  const [newName, setNewName] = createSignal("")
  const [newType, setNewType] = createSignal<Exclude<DocPropertyType, "link">>("text")
  const add = () => {
    const name = newName().trim()
    if (!validPropertyName(name) || name in properties()) {
      toast({ tone: "error", title: t`Use a new name of letters, numbers, spaces, - or _.` })
      return
    }
    const value = emptyProperty(newType(), today())
    put(name, () => value)
    stopAdding()
  }
  let addRow: HTMLButtonElement | undefined
  const stopAdding = () => {
    setAdding(false)
    setNewName("")
    // The fields go; focus returns to the row that opened them.
    queueMicrotask(() => addRow?.focus())
  }

  return (
    <section aria-label={t`Properties`} class="mb-6">
      <button
        type="button"
        aria-expanded={open()}
        class="flex h-7 items-center gap-1 rounded-md pe-2 text-sm text-fg-subtle hover:text-fg focus-visible:ring-2 focus-visible:ring-focus outline-none pointer-coarse:h-11"
        onClick={() => setOpen((value) => !value)}
      >
        <ChevronRight
          size={14}
          aria-hidden="true"
          class={cx("motion-safe:transition-transform", open() && "rotate-90")}
        />
        {t`Properties`}
        <Show when={count() > 0}>
          <span class="tabular-nums">· {count()}</span>
        </Show>
        <Show when={props.doc.restricted}>
          <span class="flex items-center gap-1">
            · <Lock size={12} aria-hidden="true" />
            {t`Restricted`}
          </span>
        </Show>
        <Show when={reviewState(props.doc, Date.now()) === "due"}>
          <span class="text-warning">· {t`Needs review`}</span>
        </Show>
      </button>
      <Show when={open()}>
        <div class="flex flex-col gap-1 border-s border-hairline ps-3 pt-1">
          <Pills
            label={t`Tags`}
            prefix="#"
            values={tags()}
            readOnly={!props.canWrite}
            suggestions={suggestions.data ?? []}
            onText={setTagText}
            onAdd={(text) => {
              // "Second tag" becomes #second-tag, as tags are written elsewhere.
              const path = normalizeTag(text.replace(/\s+/g, "-"))
              if (path === null) {
                toast({
                  tone: "error",
                  title: t`Tags use letters, numbers, - and /, like area/topic.`,
                })
                return false
              }
              put(TAGS_PROPERTY, (current) => {
                const list = listOf(current)
                return list.includes(path) ? current : { type: "list", value: [...list, path] }
              })
              return true
            }}
            onRemove={(tag) =>
              put(TAGS_PROPERTY, (current) => {
                const rest = listOf(current).filter((other) => other !== tag)
                return rest.length === 0 ? null : { type: "list", value: rest }
              })
            }
          />
          <Pills
            label={t`Aliases`}
            values={props.doc.aliases}
            readOnly={!props.canWrite}
            onAdd={(alias) => {
              if (!props.doc.aliases.includes(alias))
                setAliases.mutate(
                  { docId: props.doc.id, aliases: [...props.doc.aliases, alias] },
                  { onError: () => toast({ tone: "error", title: t`That alias cannot be used.` }) },
                )
              return true
            }}
            onRemove={(alias) =>
              setAliases.mutate({
                docId: props.doc.id,
                aliases: props.doc.aliases.filter((other) => other !== alias),
              })
            }
          />
          <For each={others()}>
            {([name, value]) =>
              value.type === "list" ? (
                <Pills
                  label={name}
                  values={value.value}
                  readOnly={!props.canWrite}
                  onAdd={(item) => {
                    put(name, (current) => {
                      const list = listOf(current)
                      return list.includes(item)
                        ? current
                        : { type: "list", value: [...list, item] }
                    })
                    return true
                  }}
                  onRemove={(item) =>
                    put(name, (current) => ({
                      type: "list",
                      value: listOf(current).filter((other) => other !== item),
                    }))
                  }
                />
              ) : (
                <div class={cx(row.root, "group")}>
                  <span class={cx(row.label, "truncate")} dir="auto" title={name}>
                    {name}
                  </span>
                  <ValueField
                    name={name}
                    value={value}
                    readOnly={!props.canWrite}
                    onChange={(next) => put(name, () => next)}
                  />
                  <Show when={props.canWrite}>
                    <button
                      type="button"
                      class={cx(
                        iconButton("ghost", "xs"),
                        "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100",
                      )}
                      aria-label={t`Remove property ${name}`}
                      onClick={() => put(name, () => null)}
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  </Show>
                </div>
              )
            }
          </For>
          <Show when={props.canWrite}>
            <Show
              when={adding()}
              fallback={
                <button
                  ref={(element) => (addRow = element)}
                  type="button"
                  class="flex h-8 items-center gap-1.5 self-start rounded-md pe-2 text-sm text-fg-subtle outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus pointer-coarse:h-11"
                  onClick={() => setAdding(true)}
                >
                  <Plus size={14} aria-hidden="true" />
                  {t`Add property`}
                </button>
              }
            >
              <form
                class={cx(row.root, "flex-wrap")}
                onSubmit={(event) => {
                  event.preventDefault()
                  add()
                }}
              >
                <input
                  ref={(element) => queueMicrotask(() => element.focus())}
                  aria-label={t`New property name`}
                  placeholder={t`Property name`}
                  dir="auto"
                  value={newName()}
                  class={cx(quietField, "h-8 w-44 min-w-0 px-2 text-sm")}
                  onInput={(event) => setNewName(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Escape") return
                    event.stopPropagation()
                    stopAdding()
                  }}
                />
                <Select
                  label={t`Property type`}
                  hideLabel
                  size="sm"
                  value={newType()}
                  options={PROPERTY_TYPES.map((type) => ({ value: type, label: typeLabel(type) }))}
                  onChange={(value) => setNewType(value as Exclude<DocPropertyType, "link">)}
                />
                <Button type="submit" size="sm" variant="primary">
                  {t`Add`}
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={stopAdding}>
                  {t`Cancel`}
                </Button>
              </form>
            </Show>
          </Show>
          <DocReview doc={props.doc} />
          <Show when={!props.doc.personal}>
            <DocAccess doc={props.doc} reviewer={props.reviewer} />
          </Show>
          <DocOrigin doc={props.doc} />
        </div>
      </Show>
      <TextConflictDialog
        open={conflict() !== undefined}
        theirs={<p dir="auto">{valueText(conflict()?.theirs ?? null)}</p>}
        mine={<p dir="auto">{valueText(conflict()?.mine ?? null)}</p>}
        onChoose={choose}
        onClose={() => setConflict(undefined)}
      />
    </section>
  )
}
