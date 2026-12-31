import type { ProviderView } from "./api.ts"

/**
 * What each provider is called where several share a name: the name with its chat model, or with
 * its address when the model is shared too. A name nobody else has stays as it is.
 */
export const providerNames = (list: ReadonlyArray<ProviderView>): ReadonlyMap<string, string> =>
  new Map(
    list.map((provider) => {
      const twins = list.filter((other) => other.name === provider.name && other.id !== provider.id)
      if (twins.length === 0) return [provider.id, provider.name]
      const detail = twins.some((other) => other.chatModel === provider.chatModel)
        ? provider.baseUrl
        : provider.chatModel
      return [provider.id, detail === "" ? provider.name : `${provider.name} (${detail})`]
    }),
  )
