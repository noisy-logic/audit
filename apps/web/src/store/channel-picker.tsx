import type { ChannelId } from "@audit/domain/ids"
import { Combobox } from "@audit/kit/select"
import { channelQuery } from "@audit/web-core/chat/queries"
import { searchResultsQuery } from "@audit/web-core/search"
import { t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import { createSignal, onCleanup } from "solid-js"
import { useTypedQuery } from "../lib/query-signal.ts"

/** Wait after the last key before searching, so typing a name asks once. */
const SEARCH_DELAY_MS = 200

/**
 * A `channel` setting: the channels whose name matches what is typed, as the server's search finds
 * them for this person, so it offers only channels they may see. The chosen one keeps its name
 * while other results come and go; one they can no longer see is named as such.
 */
export const ChannelPicker = (props: {
  label: string
  class?: string
  value: string | undefined
  onChange: (value: string | undefined) => void
}) => {
  const [typed, setTyped] = createSignal("")
  let timer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => clearTimeout(timer))
  const hits = useTypedQuery(() => searchResultsQuery({ q: typed(), types: "channel", limit: 20 }))
  const found = () => hits.data?.hits ?? []
  const chosen = useQuery(() => ({
    ...channelQuery((props.value ?? "") as ChannelId),
    enabled: props.value !== undefined && !found().some((hit) => hit.entityId === props.value),
  }))
  const options = () => {
    const list = found().map((hit) => ({ value: hit.entityId as string, label: hit.title }))
    const value = props.value
    if (value === undefined || list.some((option) => option.value === value)) return list
    // Not read while pending: that would take the form around the picker off the screen.
    const name = chosen.isPending ? undefined : chosen.data?.channel.name
    return [
      {
        value,
        label: name ?? (chosen.isError ? t`A channel you cannot see` : t`Loading…`),
      },
      ...list,
    ]
  }

  return (
    <Combobox
      label={props.label}
      hideLabel
      class={props.class}
      placeholder={t`Search channels`}
      value={props.value}
      options={options()}
      onChange={props.onChange}
      onInputChange={(text) => {
        clearTimeout(timer)
        timer = setTimeout(() => setTyped(text.trim()), SEARCH_DELAY_MS)
      }}
    />
  )
}
