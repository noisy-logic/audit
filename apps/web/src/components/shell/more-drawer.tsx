import { Trans, useLingui } from "@lingui/react/macro"
import { Link } from "@tanstack/react-router"
import type { Me } from "@audit/domain/identity/schema"
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "@audit/ui/drawer.tsx"
import { useTheme, type ThemeMode } from "@audit/ui/theme.tsx"
import {
  Calendar,
  CircleCheck,
  FileText,
  LogOut,
  type LucideIcon,
  Search,
  Settings,
  Shield,
} from "lucide-react"
import { LOCALE_NAMES, LOCALES, useChangeLocale } from "../../lib/locale.ts"
import { openCommandPalette } from "../palette/palette-store.ts"
import { useSignOut } from "./shell-hooks.ts"

type Icon = LucideIcon

/** The "More" bottom sheet of the mobile tab bar: the places and settings past the first tabs. */
export default function MoreDrawer({
  me,
  admin,
  open,
  onOpenChange,
}: {
  readonly me: Me
  readonly admin: boolean
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
}) {
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent>
        <DrawerHeader className="text-start">
          <DrawerTitle>
            <Trans>More</Trans>
          </DrawerTitle>
          <DrawerDescription className="sr-only">
            <Trans>More places in the workspace</Trans>
          </DrawerDescription>
        </DrawerHeader>
        <MoreList me={me} admin={admin} onNavigate={() => onOpenChange(false)} />
      </DrawerContent>
    </Drawer>
  )
}

const ROW_CLASS =
  "flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-start text-sm outline-none hover:bg-tint focus-visible:ring-2 focus-visible:ring-focus"

function MoreList({
  me,
  admin,
  onNavigate,
}: {
  readonly me: Me
  readonly admin: boolean
  readonly onNavigate: () => void
}) {
  const { t } = useLingui()
  const { theme, setTheme } = useTheme()
  const changeLocale = useChangeLocale(me)
  const signOut = useSignOut()
  const links: ReadonlyArray<{ to: string; label: string; icon: Icon }> = [
    { to: "/my-tasks", label: t`My tasks`, icon: CircleCheck },
    { to: "/docs", label: t`Docs`, icon: FileText },
    { to: "/calendar", label: t`Calendar`, icon: Calendar },
    { to: "/settings/profile", label: t`Settings`, icon: Settings },
    ...(admin ? [{ to: "/admin", label: t`Admin console`, icon: Shield }] : []),
  ]
  const themes: ReadonlyArray<{ value: ThemeMode; label: string }> = [
    { value: "light", label: t`Light` },
    { value: "dark", label: t`Dark` },
    { value: "system", label: t`System` },
  ]

  return (
    <div className="max-h-[70vh] space-y-1 overflow-y-auto p-2 pb-[calc(1rem+env(safe-area-inset-bottom))]">
      <button
        type="button"
        className={ROW_CLASS}
        onClick={() => {
          onNavigate()
          openCommandPalette()
        }}
      >
        <Search aria-hidden="true" className="size-4" />
        <Trans>Search</Trans>
      </button>
      {links.map((link) => (
        <Link key={link.to} to={link.to} className={ROW_CLASS} onClick={onNavigate}>
          <link.icon aria-hidden="true" className="size-4" />
          {link.label}
        </Link>
      ))}
      <fieldset aria-label={t`Theme`} className="m-0 flex min-w-0 gap-1 border-0 p-0 px-1 pt-2">
        {themes.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={theme === option.value}
            className="min-h-11 flex-1 rounded-md border px-2 text-sm aria-pressed:bg-tint aria-pressed:font-medium focus-visible:ring-2 focus-visible:ring-focus"
            onClick={() => setTheme(option.value)}
          >
            {option.label}
          </button>
        ))}
      </fieldset>
      <fieldset
        aria-label={t`Language`}
        className="m-0 flex min-w-0 flex-col gap-1 border-0 p-0 px-1 pt-2"
      >
        {LOCALES.map((locale) => (
          <button
            key={locale}
            type="button"
            className="min-h-11 w-full rounded-md border px-3 text-start text-sm focus-visible:ring-2 focus-visible:ring-focus"
            onClick={() => changeLocale.mutate(locale)}
          >
            {LOCALE_NAMES[locale]}
          </button>
        ))}
      </fieldset>
      <button
        type="button"
        className={ROW_CLASS}
        onClick={() => {
          onNavigate()
          void signOut()
        }}
      >
        <LogOut aria-hidden="true" className="size-4" />
        <Trans>Sign out</Trans>
      </button>
    </div>
  )
}
