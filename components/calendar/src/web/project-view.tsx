/**
 * A project's calendar, `/p/<project>/x/calendar/calendar`: its calendars and its tasks' due dates,
 * the view and the day in the address as on the calendar's page.
 */
import type { ProjectViewProps } from "@audit/component-sdk/web"
import { solid } from "@audit/component-sdk/web/solid"
import { CalendarScope } from "./app.tsx"
import { CalendarScreen } from "./screen.tsx"

const ProjectCalendar = (props: ProjectViewProps) => (
  <CalendarScope>
    <CalendarScreen
      project={{ id: props.projectId, slug: props.projectSlug }}
      search={props.search}
      go={(query) => props.setSearch(query, { replace: true })}
    />
  </CalendarScope>
)

export default solid(ProjectCalendar)
