import { t } from "@lingui/core/macro"
import type { MutationOptions, QueryClient } from "@tanstack/query-core"
import type { Locale, Me } from "@audit/domain/identity/schema"
import { callApi } from "./api.ts"
import { keys } from "./queries.ts"
import { toast } from "./toast.ts"

export const LOCALES: ReadonlyArray<Locale> = ["en", "es", "pt-BR"]

/** Language names are shown in their own language, so they are not translated. */
export const LOCALE_NAMES: Record<Locale, string> = {
  en: "English",
  "pt-BR": "Português (Brasil)",
  es: "Español",
}

/** Saves the user's language preference and refreshes the session so the interface follows it. */
export const changeLocaleMutation = (
  me: Me,
  queryClient: QueryClient,
): MutationOptions<unknown, Error, Locale> => ({
  mutationFn: (locale) =>
    callApi((api) =>
      api.me.updateProfile({
        payload: { displayName: me.displayName, title: me.title, timezone: me.timezone, locale },
      }),
    ),
  onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.session }),
  onError: () => toast({ tone: "error", title: t`Could not change language` }),
})
