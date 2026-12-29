import type { EntityType } from "@audit/domain/entity"
import type { Member } from "@audit/domain/identity/schema"
import type { ProjectSummary } from "@audit/domain/projects/schema"
import { DateRangeField, readerLocale } from "@audit/kit/date"
import { FilterBar, type ActiveFilters } from "@audit/kit/filter-bar"
import { layer } from "@audit/kit/recipes.ts"
import { i18n } from "@audit/web-core/i18n"
import type { SearchAddress, SearchTime } from "@audit/web-core/search-page"
import { t } from "@lingui/core/macro"
import { Show } from "solid-js"
import { typeLabel } from "./search-labels.ts"

/** The address's filters as the filter bar holds them. */
const activeOf = (address: SearchAddress): ActiveFilters => ({
  type: address.types ?? [],
  project: address.project === undefined ? [] : [address.project],
  person: address.person === undefined ? [] : [address.person],
  time: address.time === undefined ? [] : [address.time],
  mentions: address.mentions === true ? ["yes"] : [],
})

/**
 * The field and the filters: type, project, person, when it changed (a custom range opens two
 * dates) and "mentions me". A note says when the words name a project searched alone.
 */
export const SearchFilters = (props: {
  address: SearchAddress
  setAddress: (next: SearchAddress, replace?: boolean) => void
  typed: string
  onType: (next: string) => void
  searchable: ReadonlyArray<EntityType>
  projects: ReadonlyArray<ProjectSummary>
  members: ReadonlyArray<Member>
  named: ProjectSummary | undefined
}) => {
  const setActive = (next: ActiveFilters) => {
    const time = next["time"]?.[0] as SearchTime | undefined
    const { from, to, ...rest } = props.address
    props.setAddress({
      ...rest,
      types: next["type"]?.length ? next["type"] : undefined,
      project: next["project"]?.[0] as SearchAddress["project"],
      person: next["person"]?.[0] as SearchAddress["person"],
      time,
      ...(time === "custom" ? { from, to } : {}),
      mentions: next["mentions"]?.length ? true : undefined,
    })
  }
  const timeOptions = () => [
    { value: "day", label: t`Today` },
    { value: "week", label: t`Past week` },
    { value: "month", label: t`Past month` },
    { value: "year", label: t`Past year` },
    { value: "custom", label: t`Custom range` },
  ]
  return (
    <section class={layer.tray} aria-label={t`Search filters`}>
      <div class="flex flex-col gap-3 px-3 py-2.5">
        <FilterBar
          size="base"
          searchWidth="grow"
          search={props.typed}
          onSearchChange={props.onType}
          searchLabel={t`Search`}
          searchPlaceholder={t`Search tasks, projects and more…`}
          filters={[
            {
              id: "type",
              label: t`Type`,
              options: props.searchable.map((value) => ({ value, label: typeLabel(value) })),
            },
            {
              id: "project",
              label: t`Project`,
              single: true,
              options: props.projects.map((project) => ({
                value: project.id,
                label: project.name!,
              })),
            },
            {
              id: "person",
              label: t`Person`,
              single: true,
              options: props.members.map((member) => ({
                value: member.userId,
                label: member.displayName,
              })),
            },
            { id: "time", label: t`Updated`, single: true, options: timeOptions() },
            {
              id: "mentions",
              label: t`Mentions`,
              options: [{ value: "yes", label: t`Mentions me` }],
            },
          ]}
          active={activeOf(props.address)}
          onActiveChange={setActive}
        />
        <Show when={props.address.time === "custom"}>
          <DateRangeField
            label={t`Updated between`}
            locale={readerLocale(i18n.locale)}
            value={{ start: props.address.from ?? "", end: props.address.to ?? "" }}
            orderError={t`The end comes before the start.`}
            onChange={(range) =>
              props.setAddress(
                {
                  ...props.address,
                  from: range.start === "" ? undefined : range.start,
                  to: range.end === "" ? undefined : range.end,
                },
                true,
              )
            }
          />
        </Show>
        <Show when={props.named}>
          {(project) => (
            <p class="text-sm text-fg-subtle" aria-live="polite">
              {t`Only in`} <bdi class="font-medium text-fg">{project().name}</bdi>
            </p>
          )}
        </Show>
      </div>
    </section>
  )
}
