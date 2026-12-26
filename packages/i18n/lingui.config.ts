import { defineConfig } from "@lingui/cli"
import { formatter } from "@lingui/format-po"

const po = formatter({ lineNumbers: false })

/**
 * What `compile` reads: the `.po` files keep the strings of screens that do not exist yet
 * (docs/decisions/0005), and nobody should download them. Never for `extract`, which writes the
 * files back and would lose them.
 */
const used: typeof po = {
  ...po,
  parse: async (...args) => {
    const catalog = await po.parse(...args)
    return Object.fromEntries(Object.entries(catalog).filter(([, message]) => !message.obsolete))
  },
}

export default defineConfig({
  sourceLocale: "en",
  compileNamespace: "ts",
  locales: ["en", "pt-BR", "es", "pseudo"],
  pseudoLocale: { locale: "pseudo", prepend: "⟦ ", append: " ⟧", extend: 0.4 },
  fallbackLocales: { default: "en" },
  catalogs: [
    {
      path: "<rootDir>/src/locales/{locale}/messages",
      include: [
        "<rootDir>/../../apps/web/src",
        "<rootDir>/../web-core/src",
        "<rootDir>/../../apps/server/src",
      ],
    },
  ],
  format: process.env.AUDIT_I18N_USED_ONLY === "1" ? used : po,
})
