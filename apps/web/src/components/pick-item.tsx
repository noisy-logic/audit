/**
 * The app's item picker for components (`context.pickItem`): the palette's dialog and its quick
 * search, over the types the component asks for. With nothing typed it lists what the person
 * opened lately; typed, what the search finds, which never holds an item they may not see. Drawn
 * under the signed-in frame's owner for the query cache and the words, removed once answered.
 */
import type { PickedItem, PickItemOptions } from "@audit/component-sdk/web"
import { displayTaskRef } from "@audit/domain/projects/refs"
import type { SearchHit } from "@audit/domain/search/schema"
import { CommandPalette, type CommandItem } from "@audit/kit/command"
import { SEARCH_DELAY_MS } from "@audit/web-core/palette/match"
import { projectsQuery } from "@audit/web-core/queries"
import { quickFindQuery, searchResultsQuery } from "@audit/web-core/search"
import { t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import CircleCheck from "lucide-solid/icons/circle-check"
import FileText from "lucide-solid/icons/file-text"
import Puzzle from "lucide-solid/icons/puzzle"
import { createMemo, createSignal, onCleanup, type Owner, runWithOwner } from "solid-js"
import { render } from "solid-js/web"
import { useTypedQuery } from "../lib/query-signal.ts"

const NO_HITS: ReadonlyArray<SearchHit> = []

const Picker = (props: {
  readonly options: PickItemOptions
  readonly onPick: (item: PickedItem | null) => void
}) => {
  const [open, setOpen] = createSignal(true)
  const [query, setQuery] = createSignal("")
  const [searched, setSearched] = createSignal("")
  let timer: number | undefined
  onCleanup(() => window.clearTimeout(timer))
  const types = new Set(props.options.types)
  // What is linked already is not offered again: picking it would do nothing.
  const linked = new Set(props.options.linked ?? [])
  const recents = useTypedQuery(() => ({ ...quickFindQuery(""), enabled: searched() === "" }))
  const found = useTypedQuery(() => ({
    ...searchResultsQuery({ q: searched(), types: [...types].join(","), limit: 20 }),
    enabled: searched() !== "",
    staleTime: 15_000,
  }))
  const projects = useQuery(() => projectsQuery)
  const hits = createMemo(() =>
    (searched() === ""
      ? (recents.data ?? NO_HITS).filter((hit) => types.has(hit.type))
      : (found.data?.hits ?? NO_HITS)
    ).filter((hit) => !linked.has(hit.entityId)),
  )
  let picked: PickedItem | null = null
  // The palette closes before it runs the row chosen: the answer waits for that row.
  const close = () => {
    setOpen(false)
    queueMicrotask(() => props.onPick(picked))
  }
  /** A task reads as its ref and project ("engineering#24 · Engineering"), anything else as its project. */
  const hintOf = (hit: SearchHit) => {
    const task = /^\/p\/([^/]+)\/t\/(\d+)/.exec(hit.url)
    const ref =
      task === null ? undefined : displayTaskRef(decodeURIComponent(task[1]!), Number(task[2]))
    const project = projects.data?.find((one) => one.id === hit.projectId)?.name
    return [ref, project].filter(Boolean).join(" · ") || undefined
  }
  const items = createMemo((): ReadonlyArray<CommandItem> =>
    hits().map((hit) => ({
      id: hit.entityId,
      label: hit.title,
      hint: hintOf(hit),
      icon: hit.type === "task" ? CircleCheck : hit.type === "doc" ? FileText : Puzzle,
      onSelect: () => {
        picked = {
          id: hit.entityId,
          type: hit.type,
          title: hit.title,
          href: hit.url,
          restricted: false,
          deleted: false,
        }
      },
    })),
  )
  return (
    <CommandPalette
      open={open()}
      onOpenChange={(next) => {
        if (!next && open()) close()
      }}
      label={props.options.title ?? t`Choose an item`}
      placeholder={t`Search by title…`}
      query={query()}
      onQueryChange={(next) => {
        setQuery(next)
        window.clearTimeout(timer)
        timer = window.setTimeout(() => setSearched(next.trim()), SEARCH_DELAY_MS)
      }}
      groups={[
        {
          label: searched() === "" ? t`Recent` : t`Results`,
          items: searched() === query().trim() ? items() : [],
        },
      ]}
      filter={false}
      busy={
        query().trim() !== "" &&
        (searched() !== query().trim() || (searched() === "" ? recents : found).isFetching)
      }
      more={searched() !== "" && (found.data?.nextCursor ?? null) !== null}
      // With nothing typed and nothing opened lately, "No results" would read as a failed search.
      empty={
        query().trim() === "" ? (
          <p class="px-2 py-6 text-center text-base text-fg-subtle">
            {t`Nothing opened lately. Type a title to search.`}
          </p>
        ) : undefined
      }
    />
  )
}

/** Opens the picker; the item picked, or `null` once it closed without one. */
export const pickItem = (
  options: PickItemOptions,
  owner: Owner | null,
): Promise<PickedItem | null> => {
  const { promise, resolve } = Promise.withResolvers<PickedItem | null>()
  const host = document.createElement("div")
  document.body.append(host)
  const dispose = runWithOwner(owner, () =>
    render(
      () => (
        <Picker
          options={options}
          onPick={(item) => {
            resolve(item)
            // After the dialog's own close has run, focus back where it was.
            queueMicrotask(() => {
              dispose?.()
              host.remove()
            })
          }}
        />
      ),
      host,
    ),
  )
  return promise
}
