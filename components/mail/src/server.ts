/** The package's server entry: the mail component with production settings and no test seams. */
import { defineServer } from "@audit/component-sdk/server"
import { createMailServer } from "./mail.ts"

export default defineServer(createMailServer())
