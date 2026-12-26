/** The package's server entry: the assistant with the providers' real models. */
import { defineComponent } from "@audit/component-sdk/server"
import { createAssistantServer } from "./component.ts"

export default defineComponent(createAssistantServer())
