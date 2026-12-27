/** An event inside a doc (`![[event]]`): its card. */
import type { EmbedProps } from "@audit/component-sdk/web"
import { solid } from "@audit/component-sdk/web/solid"
import { CalendarScope } from "./app.tsx"
import { EventEmbed } from "./cards.tsx"

const Embed = (props: EmbedProps) => (
  <CalendarScope>
    <EventEmbed id={props.id} />
  </CalendarScope>
)

export default solid(Embed)
