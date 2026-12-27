/** The package's server entry. */
import { defineComponent } from "@audit/component-sdk/server"
import { createGraphServer } from "./component.ts"

export default defineComponent(createGraphServer())
