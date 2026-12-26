/**
 * The test host resolves links as the server does: a card's own texts (kind, status, field
 * labels) in each person's language.
 */
import { expect, test } from "bun:test"
import type { ComponentManifest } from "../src/manifest.ts"
import { createTestHost, member } from "../src/testing.ts"

const manifest: ComponentManifest = {
  manifestVersion: 2,
  id: "git",
  name: "Git",
  version: "1.0.0",
  description: "Issues",
  engines: { audit: "*" },
  permissions: [],
  contributes: {
    links: [{ id: "issue", title: "Issues", patterns: ["https://git.example/:repo/issues/:n"] }],
  },
}

test("a card's own texts are in each person's language", async () => {
  const host = await createTestHost({ manifest, database: false })
  host.links.provide("issue", {
    parse: (url) => url.pathname.slice(1),
    resolve: async (keys) =>
      Object.fromEntries(
        keys.map((key) => [
          key,
          {
            state: "visible",
            card: {
              kind: { en: "Issue", "pt-BR": "Questão" },
              title: "Fix login",
              url: `https://git.example/${key}`,
              status: { label: { en: "Open", "pt-BR": "Aberta" }, tone: "open" },
              fields: [{ label: { en: "Milestone", es: "Hito" }, value: "v2" }],
            },
          },
        ]),
      ),
  })
  const mia = member("Mia")
  const ana = { ...member("Ana"), locale: "pt-BR" }
  const eva = { ...member("Eva"), locale: "es" }
  for (const person of [mia, ana, eva]) host.people.add(person)
  const key = host.linkKey("https://git.example/a/issues/1")!
  const card = async (userId: string) => {
    const view = (await host.resolveLinks(userId, [key]))[key]
    return view?.state === "visible"
      ? [view.card.kind, view.card.status?.label, view.card.fields?.[0]?.label]
      : view
  }
  expect(await card(mia.id)).toEqual(["Issue", "Open", "Milestone"])
  expect(await card(ana.id)).toEqual(["Questão", "Aberta", "Milestone"])
  expect(await card(eva.id)).toEqual(["Issue", "Open", "Hito"])
  await host.close()
})
