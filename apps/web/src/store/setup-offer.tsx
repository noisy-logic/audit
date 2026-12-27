import type { Locale } from "@audit/domain/identity/schema"
import { Checkbox } from "@audit/kit/choice"
import { callApi } from "@audit/web-core/api"
import { i18n } from "@audit/web-core/i18n"
import { t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import { For, Show } from "solid-js"

/**
 * The official components the server came with, offered while the workspace is created. None is
 * chosen by default; each says in one line what it adds.
 */
export const SetupComponentOffer = (props: {
  chosen: ReadonlySet<string>
  onChange: (chosen: ReadonlySet<string>) => void
}) => {
  const offer = useQuery(() => ({
    queryKey: ["setup", "components", i18n.locale] as const,
    queryFn: () =>
      callApi((api) => api.setup.components({ query: { locale: i18n.locale as Locale } })),
    retry: false,
  }))
  const components = () => offer.data?.components ?? []

  return (
    <Show when={components().length > 0}>
      <fieldset class="flex flex-col gap-3">
        <legend class="text-base font-medium text-fg">{t`Components`}</legend>
        <p class="-mt-1 text-sm text-fg-subtle">
          {t`Optional. Each adds a feature; you can turn them on later in Admin, Components.`}
        </p>
        <For each={components()}>
          {(component) => (
            <Checkbox
              label={component.name}
              description={component.description}
              checked={props.chosen.has(component.id)}
              onChange={(on) => {
                const next = new Set(props.chosen)
                if (on) next.add(component.id)
                else next.delete(component.id)
                props.onChange(next)
              }}
            />
          )}
        </For>
      </fieldset>
    </Show>
  )
}
