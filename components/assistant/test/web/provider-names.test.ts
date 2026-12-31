import { expect, test } from "bun:test"
import type { ProviderView } from "../../src/web/api.ts"
import { providerNames } from "../../src/web/provider-names.ts"

const provider = (id: string, name: string, chatModel: string, baseUrl: string): ProviderView => ({
  id,
  kind: "openai",
  name,
  baseUrl,
  chatModel,
  embeddingModel: "embed",
  models: [],
  embeddingDimensions: 768,
  hasKey: false,
  keyLast4: null,
  status: "untested",
  lastTestedAt: null,
  lastTestError: null,
})

test("providers of one name are told apart by their model, else their address", () => {
  const names = providerNames([
    provider("a", "Local model", "mock-chat", "http://localhost:1"),
    provider("b", "Local model", "llama", "http://localhost:2"),
    provider("c", "Cloud", "gpt", "https://cloud.example"),
    provider("d", "Twin", "same", "http://one.example"),
    provider("e", "Twin", "same", "http://two.example"),
  ])
  expect([...names.values()]).toEqual([
    "Local model (mock-chat)",
    "Local model (llama)",
    "Cloud",
    "Twin (http://one.example)",
    "Twin (http://two.example)",
  ])
})
