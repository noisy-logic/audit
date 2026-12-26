import { useLingui, Trans } from "@lingui/react/macro"
import { Link, useRouterState } from "@tanstack/react-router"
import { useState } from "react"
import type { Me } from "@audit/domain/identity/schema"
import { isWorkspaceAdmin } from "@audit/domain/roles"
import { Avatar, AvatarFallback } from "@audit/ui/avatar.tsx"
import { Kbd } from "@audit/ui/kbd.tsx"
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuLinkItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger,
} from "@audit/ui/menu.tsx"
import {
  Sidebar,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuLabel,
  SidebarResizeHandle,
} from "@audit/ui/sidebar.tsx"
import { useTheme, type Density, type ThemeMode } from "@audit/ui/theme.tsx"
import {
  Building,
  ChevronsUpDown,
  Keyboard,
  LogOut,
  Search,
  Settings,
  Shield,
  User,
  UserPlus,
} from "lucide-react"
import { LOCALE_NAMES, LOCALES } from "@audit/web-core/locale"
import { useChangeLocale } from "../../lib/locale.ts"
import { unsentWorkOf, type UnsentWork } from "@audit/web-core/person-storage"
import { modKey } from "@audit/web-core/platform"
import { ConfirmDialog } from "../actions/confirm-dialog.tsx"
import { openCommandPalette } from "@audit/web-core/palette/store"
import { openShortcutsHelp } from "@audit/web-core/shortcuts/help-store"
import { entryPath, isEntryActive, navEntriesFor } from "@audit/web-core/navigation"
import { initials } from "@audit/web-core/path"
import { signOut } from "@audit/web-core/sign-out-flow"
import { unsyncedDocCount } from "@audit/web-core/docs/unsynced-docs"
import { SidebarViews } from "./sidebar-views.tsx"
import { NavIcon, useNavigationEntries } from "./navigation.tsx"

/** Workspace name; its menu holds invites, the admin console, workspace settings and shortcuts. */
function WorkspaceMenu({ me }: { readonly me: Me }) {
  const admin = isWorkspaceAdmin(me.role)
  const workspaceName = me.workspace.name
  return (
    <Menu>
      <MenuTrigger
        render={<SidebarMenuButton tooltip={workspaceName} className="h-10 max-md:h-12" />}
      >
        <span
          aria-hidden="true"
          className="flex size-6 shrink-0 items-center justify-center rounded-md bg-accent text-xs font-semibold text-accent-fg"
        >
          {initials(workspaceName)}
        </span>
        <SidebarMenuLabel className="font-semibold">{workspaceName}</SidebarMenuLabel>
        <ChevronsUpDown
          aria-hidden="true"
          className="ms-auto text-fg-muted group-data-collapsed/sidebar:hidden"
        />
      </MenuTrigger>
      <MenuContent align="start" side="bottom" className="w-60">
        {admin && (
          <>
            <MenuLinkItem render={<Link to="/admin/invites" />}>
              <UserPlus aria-hidden="true" />
              <Trans>Invite people</Trans>
            </MenuLinkItem>
            <MenuLinkItem render={<Link to="/admin" />}>
              <Shield aria-hidden="true" />
              <Trans>Admin console</Trans>
            </MenuLinkItem>
            <MenuLinkItem render={<Link to="/admin/workspace" />}>
              <Building aria-hidden="true" />
              <Trans>Workspace settings</Trans>
            </MenuLinkItem>
            <MenuSeparator />
          </>
        )}
        <MenuItem onClick={openShortcutsHelp}>
          <Keyboard aria-hidden="true" />
          <Trans>Keyboard shortcuts</Trans>
          <Kbd className="ms-auto" aria-hidden="true">
            ?
          </Kbd>
        </MenuItem>
      </MenuContent>
    </Menu>
  )
}

/** Opens the command palette; shows its shortcut. */
function QuickSearch() {
  const { t } = useLingui()
  const shortcut = modKey() === "⌘" ? "⌘K" : "Ctrl K"
  const label = t`Quick search`
  return (
    <SidebarMenuButton
      tooltip={`${label} (${shortcut})`}
      aria-keyshortcuts="Control+K Meta+K /"
      onClick={() => openCommandPalette()}
      className="text-fg-muted ring-1 ring-hairline bg-surface hover:bg-tint group-data-collapsed/sidebar:bg-transparent group-data-collapsed/sidebar:ring-0"
    >
      <Search aria-hidden="true" />
      <SidebarMenuLabel>{label}</SidebarMenuLabel>
      <Kbd className="ms-auto group-data-collapsed/sidebar:hidden max-md:hidden" aria-hidden="true">
        {shortcut}
      </Kbd>
    </SidebarMenuButton>
  )
}

/** Signed-in person: profile, settings, theme, density, language and sign-out. */
function AccountMenu({ me }: { readonly me: Me }) {
  const { t } = useLingui()
  const { theme, setTheme, density, setDensity } = useTheme()
  const changeLocale = useChangeLocale(me)
  // Unsent drafts and unsaved edits live only in this browser and go with sign-out: ask first.
  const [unsent, setUnsent] = useState<UnsentWork | null>(null)
  const [leaving, setLeaving] = useState(false)
  const leave = () => {
    setLeaving(true)
    signOut(me.userId).catch(() => setLeaving(false))
  }
  const requestSignOut = () => {
    const stored = unsentWorkOf(me.userId)
    const work = { ...stored, docs: stored.docs + unsyncedDocCount() }
    if (work.drafts + work.docs > 0) setUnsent(work)
    else leave()
  }

  return (
    <>
      <Menu>
        <MenuTrigger
          render={<SidebarMenuButton tooltip={me.displayName} className="h-11 max-md:h-12" />}
        >
          <Avatar className="size-7 shrink-0" aria-hidden="true">
            <AvatarFallback>{initials(me.displayName)}</AvatarFallback>
          </Avatar>
          <SidebarMenuLabel className="grid leading-tight">
            <span className="truncate font-medium">{me.displayName}</span>
            <span className="truncate text-xs text-fg-muted">{me.email}</span>
          </SidebarMenuLabel>
          <ChevronsUpDown
            aria-hidden="true"
            className="ms-auto text-fg-muted group-data-collapsed/sidebar:hidden"
          />
        </MenuTrigger>
        <MenuContent align="start" side="top" className="w-64">
          <MenuLinkItem render={<Link to="/settings/profile" />}>
            <User aria-hidden="true" />
            <Trans>Profile</Trans>
          </MenuLinkItem>
          <MenuLinkItem render={<Link to="/settings/notifications" />}>
            <Settings aria-hidden="true" />
            <Trans>Settings</Trans>
          </MenuLinkItem>
          <MenuSeparator />
          <MenuRadioGroup value={theme} onValueChange={(value) => setTheme(value as ThemeMode)}>
            <MenuLabel>
              <Trans>Theme</Trans>
            </MenuLabel>
            <MenuRadioItem value="light">
              <Trans>Light</Trans>
            </MenuRadioItem>
            <MenuRadioItem value="dark">
              <Trans>Dark</Trans>
            </MenuRadioItem>
            <MenuRadioItem value="system">
              <Trans>System</Trans>
            </MenuRadioItem>
          </MenuRadioGroup>
          <MenuSeparator />
          <MenuRadioGroup value={density} onValueChange={(value) => setDensity(value as Density)}>
            <MenuLabel>
              <Trans>Density</Trans>
            </MenuLabel>
            <MenuRadioItem value="comfortable">
              <Trans>Comfortable</Trans>
            </MenuRadioItem>
            <MenuRadioItem value="compact">
              <Trans>Compact</Trans>
            </MenuRadioItem>
          </MenuRadioGroup>
          <MenuSeparator />
          <MenuSub>
            <MenuSubTrigger>
              <Trans>Language</Trans>
            </MenuSubTrigger>
            <MenuSubContent>
              <MenuRadioGroup
                value={me.locale ?? ""}
                onValueChange={(value) => {
                  const locale = LOCALES.find((candidate) => candidate === value)
                  if (locale !== undefined) changeLocale.mutate(locale)
                }}
              >
                {LOCALES.map((locale) => (
                  <MenuRadioItem key={locale} value={locale}>
                    {LOCALE_NAMES[locale]}
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuSubContent>
          </MenuSub>
          <MenuSeparator />
          <MenuItem onClick={requestSignOut}>
            <LogOut aria-hidden="true" />
            <Trans>Sign out</Trans>
          </MenuItem>
        </MenuContent>
      </Menu>
      <ConfirmDialog
        open={unsent !== null}
        title={t`Sign out and discard unsent work?`}
        description={
          unsent !== null && unsent.drafts > 0 && unsent.docs > 0
            ? t`You have unsent chat messages and unsaved document edits. They are kept only in this browser and are deleted when you sign out.`
            : unsent !== null && unsent.docs > 0
              ? t`You have unsaved document edits. They are kept only in this browser and are deleted when you sign out.`
              : t`You have unsent chat messages. They are kept only in this browser and are deleted when you sign out.`
        }
        confirmLabel={t`Sign out and discard`}
        pending={leaving}
        onOpenChange={(open) => {
          if (!open) setUnsent(null)
        }}
        onConfirm={leave}
      />
    </>
  )
}

/** Footer rows from the registry (Admin for owners and admins). */
function FooterLinks({ me }: { readonly me: Me }) {
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const entries = navEntriesFor(useNavigationEntries(), "sidebar", {
    admin: isWorkspaceAdmin(me.role),
    manager: false,
  }).filter((entry) => entry.group === "footer")
  return entries.map((entry) => {
    const label = entry.label()
    return (
      <SidebarMenuItem key={entry.id}>
        <SidebarMenuButton
          render={<Link to={entryPath(entry, undefined)} />}
          data-nav-key={entry.id}
          tooltip={label}
          isActive={isEntryActive(entry, pathname, undefined)}
        >
          <NavIcon name={entry.icon} />
          <SidebarMenuLabel>{label}</SidebarMenuLabel>
        </SidebarMenuButton>
      </SidebarMenuItem>
    )
  })
}

/**
 * Header, sliding views and footer of the sidebar. Shared by the desktop column and the phone
 * drawer, so both show the same views.
 */
export function SidebarBody({ me }: { readonly me: Me }) {
  return (
    <>
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <WorkspaceMenu me={me} />
          </SidebarMenuItem>
          <SidebarMenuItem className="pt-1">
            <QuickSearch />
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarViews me={me} />
      <SidebarFooter>
        <SidebarMenu>
          <FooterLinks me={me} />
          <SidebarMenuItem>
            <AccountMenu me={me} />
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
    </>
  )
}

/**
 * Desktop navigation column: 260 px by default, resizable from 220 to 360 px, collapsible to a
 * 57 px rail with `Ctrl/⌘ \`. Below 768 px the phone drawer shows the same body.
 */
export function AppSidebar({ me }: { readonly me: Me }) {
  const { t } = useLingui()
  return (
    <Sidebar aria-label={t`Sidebar`}>
      <SidebarBody me={me} />
      <SidebarResizeHandle />
    </Sidebar>
  )
}
