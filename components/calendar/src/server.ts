/** The package's server entry: the calendar with the real clock. */
import { defineComponent } from "@audit/component-sdk/server"
import { createCalendarServer } from "./component.ts"

export default defineComponent(createCalendarServer())
