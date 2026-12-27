/** The package's server entry: the provider, registered before the server listens. */
import { defineComponent } from "@audit/component-sdk/server"
import { createProvider } from "./provider.ts"

export default defineComponent({
  register: (host) => host.auth.provider(createProvider(host.auth, host.url)),
})
