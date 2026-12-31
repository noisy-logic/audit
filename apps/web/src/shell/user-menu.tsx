import type { Me } from "@audit/domain/identity/schema"
import { LOCALE_NAMES, LOCALES, type Locale } from "@audit/i18n"
import { Avatar } from "@audit/kit/avatar"
import { createMedia } from "@audit/kit/media.ts"
import { Menu } from "@audit/kit/menu"
import { cx, iconButton } from "@audit/kit/recipes.ts"
import { i18n } from "@audit/web-core/i18n"
import { changeLocaleMutation } from "@audit/web-core/locale"
import { openShortcutsHelp } from "@audit/web-core/shortcuts/help-store"
import { signOut } from "@audit/web-core/sign-out-flow"
import { unsentWorkOf } from "@audit/web-core/person-storage"
import type { ThemeMode } from "@audit/web-core/theme"
import { t } from "@lingui/core/macro"
import { useMutation, useQueryClient } from "@tanstack/solid-query"
import { useNavigate } from "@tanstack/solid-router"
import Keyboard from "lucide-solid/icons/keyboard"
import Languages from "lucide-solid/icons/languages"
import LogOut from "lucide-solid/icons/log-out"
import Settings from "lucide-solid/icons/settings"
import SunMoon from "lucide-solid/icons/sun-moon"
import type { Accessor } from "solid-js"
import { askFirst } from "../actions/entity-menu.tsx"
import { useSingleKeys } from "../lib/reactive.ts"
import { chooseTheme } from "./theme.ts"

/** Signs out, first saying what only this browser holds and would be lost: drafts, unsaved edits. */
const confirmSignOut = (userId: string) => {
  const unsent = unsentWorkOf(userId)
  if (unsent.drafts === 0 && unsent.docs === 0) {
    void signOut(userId)
    return
  }
  const lost = [
    unsent.drafts > 0 ? t`You have unsent chat messages.` : "",
    unsent.docs > 0 ? t`You have doc edits not saved yet.` : "",
  ]
  askFirst(
    {
      title: t`Sign out and lose them?`,
      description: `${lost.filter(Boolean).join(" ")} ${t`They are kept only in this browser.`}`,
      confirmLabel: t`Sign out and discard`,
    },
    () => void signOut(userId),
  )
}

/** The person's menu at the end of the top bar: settings, theme, language, shortcuts, sign out. */
export const UserMenu = (props: { me: Me; theme: Accessor<ThemeMode> }) => {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const changeLocale = useMutation(() => changeLocaleMutation(props.me, queryClient))
  const coarse = createMedia("(pointer: coarse)")
  const singleKeys = useSingleKeys()
  return (
    <Menu
      placement="bottom-end"
      entries={[
        {
          type: "group",
          label: props.me.email,
          entries: [
            {
              label: t`Settings`,
              icon: Settings,
              onSelect: () => void navigate({ to: "/settings/profile" }),
            },
            {
              type: "submenu",
              label: t`Theme`,
              icon: SunMoon,
              entries: [
                {
                  type: "radio",
                  value: props.theme(),
                  onChange: (value) => chooseTheme(value as ThemeMode),
                  options: [
                    { value: "light", label: t`Light` },
                    { value: "dark", label: t`Dark` },
                    { value: "system", label: t`System` },
                  ],
                },
              ],
            },
            {
              type: "submenu",
              label: t`Language`,
              icon: Languages,
              entries: [
                {
                  type: "radio",
                  value: i18n.locale,
                  onChange: (value) => changeLocale.mutate(value as Locale),
                  // Each language is named in itself, so nobody has to read a language they do not know.
                  options: LOCALES.map((locale) => ({
                    value: locale,
                    label: LOCALE_NAMES[locale],
                  })),
                },
              ],
            },
            // The account menu is the one menu that lists them; a touch screen has no keys.
            ...(coarse()
              ? []
              : [
                  {
                    label: t`Keyboard shortcuts`,
                    icon: Keyboard,
                    shortcut: singleKeys() ? "?" : undefined,
                    onSelect: openShortcutsHelp,
                  },
                ]),
          ],
        },
        { type: "separator" },
        { label: t`Sign out`, icon: LogOut, onSelect: () => confirmSignOut(props.me.userId) },
      ]}
      trigger={(trigger) => (
        <button {...trigger} type="button" class={cx(iconButton("ghost", "base"), "rounded-full")}>
          {/* Named by hidden text, not aria-label: the initials shown are a picture of the name,
              and a label that does not contain what is visible confuses voice control. */}
          <span class="sr-only">{t`Account: ${props.me.displayName}`}</span>
          <span aria-hidden="true" class="contents">
            <Avatar name={props.me.displayName} size="sm" />
          </span>
        </button>
      )}
    />
  )
}
