/** The calendar's page, `/x/calendar/`: the screen, its view and day in the address. */
import type { PageProps } from "@audit/component-sdk/web"
import { solid, useComponent } from "@audit/component-sdk/web/solid"
import { CalendarScope } from "./app.tsx"
import { CalendarScreen } from "./screen.tsx"

const CalendarPage = (props: PageProps) => {
  const context = useComponent()
  return (
    <CalendarScope>
      <CalendarScreen
        search={props.search}
        go={(query) => {
          const text = query.toString()
          context.navigate(text === "" ? "/" : `/?${text}`, { replace: true })
        }}
      />
    </CalendarScope>
  )
}

export default solid(CalendarPage)
