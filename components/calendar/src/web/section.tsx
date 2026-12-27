/** The events a task or a doc is scheduled for, beside its page: cards only. */
import type { SectionProps } from "@audit/component-sdk/web"
import { solid } from "@audit/component-sdk/web/solid"
import { CalendarScope } from "./app.tsx"
import { LinkedEvents } from "./cards.tsx"

const Section = (props: SectionProps) => (
  <CalendarScope>
    <LinkedEvents on={props.on} id={props.id} />
  </CalendarScope>
)

export default solid(Section)
