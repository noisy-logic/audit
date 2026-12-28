import { t } from "@lingui/core/macro"

/** A sign-in provider as people know it: the built-in one is their email and password. */
export const signInName = (provider: string) =>
  provider === "builtin" ? t`Email and password` : provider
