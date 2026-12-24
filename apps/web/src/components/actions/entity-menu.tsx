import { useState, type MouseEvent, type ReactElement, type ReactNode } from "react"
import { MoreHorizontal } from "lucide-react"
import { toast } from "sonner"
import { useLingui } from "@lingui/react/macro"
import { Button } from "@audit/ui/button.tsx"
import { Spinner } from "@audit/ui/spinner.tsx"
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@audit/ui/context-menu.tsx"
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuShortcut,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger,
} from "@audit/ui/menu.tsx"
import { ConfirmDialog } from "./confirm-dialog.tsx"
import { TextField } from "../form.tsx"
import { useEntityActions } from "./use-entity-actions.ts"
import type { ActionGroup, EntityAction, EntityTarget } from "./types.ts"

type Request = (action: EntityAction) => void

const renderAction = (action: EntityAction, request: Request): ReactNode => {
  const Icon = action.icon
  const icon = Icon ? <Icon aria-hidden /> : null
  if (action.children !== undefined) {
    return (
      <MenuSub key={action.id}>
        <MenuSubTrigger disabled={action.disabled}>
          {icon}
          {action.label}
        </MenuSubTrigger>
        <MenuSubContent>{menuItems([action.children], request)}</MenuSubContent>
      </MenuSub>
    )
  }
  const blocked = action.disabled === true || action.pending === true
  return (
    <MenuItem
      key={action.id}
      disabled={blocked}
      variant={action.variant ?? "default"}
      onClick={() => request(action)}
    >
      {action.pending ? <Spinner /> : icon}
      <span className="min-w-0 truncate">{action.label}</span>
      {action.shortcut !== undefined ? <MenuShortcut>{action.shortcut}</MenuShortcut> : null}
      {blocked && action.disabledReason !== undefined ? (
        <span className="text-fg-muted ms-auto ps-4 text-xs">{action.disabledReason}</span>
      ) : null}
    </MenuItem>
  )
}

/** Renders groups in order, separated, so context and dropdown menus show the same data. */
const menuItems = (groups: ReadonlyArray<ActionGroup>, request: Request): ReactNode[] =>
  groups.flatMap((group, index) => {
    const items = group.map((action) => renderAction(action, request))
    return index === 0 ? items : [<MenuSeparator key={`sep-${index}`} />, ...items]
  })

/**
 * The shared confirm for destructive actions. Its state lives in the wrapper,
 * outside the menu, so it survives the menu closing.
 */
const useConfirmRequest = () => {
  const [pending, setPending] = useState<EntityAction | null>(null)
  const request = (action: EntityAction, run: (action: EntityAction) => void) => {
    if (action.confirm !== undefined) setPending(action)
    else run(action)
  }
  return { pending, setPending, request }
}

const runAction = (action: EntityAction) => action.run?.()

interface ConfirmHostProps {
  readonly pending: EntityAction | null
  readonly onClose: () => void
}

const ConfirmHost = ({ pending, onClose }: ConfirmHostProps) => {
  const { t } = useLingui()
  const confirm = pending?.confirm
  const required = confirm?.typeToConfirm
  const [typed, setTyped] = useState("")
  const [typedFor, setTypedFor] = useState<EntityAction | null>(null)
  if (typedFor !== pending) {
    setTypedFor(pending)
    setTyped("")
  }
  const matches = required === undefined || typed === required
  const submit = () => {
    if (!matches || pending === null) return
    runAction(pending)
    onClose()
  }
  return (
    <ConfirmDialog
      open={pending !== null}
      title={confirm?.title ?? ""}
      description={confirm?.description ?? ""}
      confirmLabel={confirm?.confirmLabel ?? t`Confirm`}
      confirmDisabled={!matches}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
      onConfirm={submit}
    >
      {required !== undefined && (
        <TextField
          name="confirm-type"
          label={t`Type ${required} to confirm`}
          width="xs"
          autoComplete="off"
          value={typed}
          onChange={(event) => setTyped(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault()
              submit()
            }
          }}
        />
      )}
    </ConfirmDialog>
  )
}

export type EntityContextMenuProps = {
  /** The element that opens the menu; it receives the trigger's props. */
  readonly children: ReactElement
} & (
  | { readonly target: EntityTarget; readonly targetAt?: undefined }
  | {
      readonly target?: undefined
      /**
       * One trigger over many items drawn without elements of their own (the graph canvas): the
       * item the menu opens for, picked from the opening event; `null` (nothing there) opens none.
       */
      readonly targetAt: (event: MouseEvent<HTMLElement>) => EntityTarget | null
    }
)

/**
 * Right-click (or long-press) menu for an entity. The only place that intercepts `contextmenu`;
 * the browser's native menu stays everywhere else. Keyboard users have `EntityActionsButton`.
 */
export const EntityContextMenu = ({ target, targetAt, children }: EntityContextMenuProps) => {
  const [open, setOpen] = useState(false)
  const [picked, setPicked] = useState<EntityTarget | null>(null)
  const groups = useEntityActions(targetAt === undefined ? target : picked, open)
  const confirm = useConfirmRequest()
  // A picking trigger stays mounted whatever it last picked, so its element is never replaced.
  if (targetAt === undefined && groups.length === 0) return <>{children}</>
  const request: Request = (action) => confirm.request(action, runAction)
  return (
    <>
      <ContextMenu onOpenChange={setOpen}>
        <ContextMenuTrigger
          render={children}
          {...(targetAt === undefined
            ? {}
            : {
                onContextMenu: (
                  event: MouseEvent<HTMLElement> & { readonly preventBaseUIHandler: () => void },
                ) => {
                  const next = targetAt(event)
                  if (next === null) event.preventBaseUIHandler()
                  else setPicked(next)
                },
              })}
        />
        <ContextMenuContent>{menuItems(groups, request)}</ContextMenuContent>
      </ContextMenu>
      <ConfirmHost pending={confirm.pending} onClose={() => confirm.setPending(null)} />
    </>
  )
}

export interface EntityActionPromptProps {
  readonly target: EntityTarget
  /** The action's id, as in the menus (`delete`, `rename`…). */
  readonly actionId: string
}

/**
 * Runs one menu action without the menu, for a keyboard shortcut (Delete in the docs tree): it
 * waits for the action's data, asks the same confirm the menu would, or says why it cannot run.
 * It acts once; mount a new one (a new `key`) for the next request. It stays mounted after its
 * confirm closes, so the dialog can hand focus back.
 */
export const EntityActionPrompt = ({ target, actionId }: EntityActionPromptProps) => {
  const groups = useEntityActions(target, true)
  const confirm = useConfirmRequest()
  const [started, setStarted] = useState(false)
  // A dialog opened without a trigger hands focus back to nothing; the shortcut's element takes it.
  const [origin] = useState(() => document.activeElement)
  const action = groups.flat().find((candidate) => candidate.id === actionId)
  if (!started && action !== undefined && action.pending !== true) {
    setStarted(true)
    if (action.disabled === true) {
      const reason = action.disabledReason
      if (reason !== undefined) queueMicrotask(() => toast.error(reason))
    } else if (action.confirm === undefined) {
      queueMicrotask(() => runAction(action))
    } else {
      confirm.setPending(action)
    }
  }
  return (
    <ConfirmHost
      pending={confirm.pending}
      onClose={() => {
        confirm.setPending(null)
        requestAnimationFrame(() => {
          const current = document.activeElement
          if ((current === null || current === document.body) && origin instanceof HTMLElement) {
            origin.focus()
          }
        })
      }}
    />
  )
}

export interface EntityActionsButtonProps {
  readonly target: EntityTarget
  readonly label: string
  /** Button size; compact rows (sidebar) use `icon-sm` so the trigger fits inside the row. */
  readonly size?: "icon" | "icon-sm"
  /** `-1` where the button sits in a composite widget that roves its own tab stop. */
  readonly tabIndex?: number
}

/** Visible "…" menu with the same actions as the context menu, for touch and keyboard users. */
export const EntityActionsButton = ({
  target,
  label,
  size = "icon",
  tabIndex,
}: EntityActionsButtonProps) => {
  const [open, setOpen] = useState(false)
  const groups = useEntityActions(target, open)
  const confirm = useConfirmRequest()
  if (groups.length === 0) return null
  const request: Request = (action) => confirm.request(action, runAction)
  return (
    <>
      <Menu open={open} onOpenChange={setOpen}>
        <MenuTrigger
          render={<Button variant="ghost" size={size} aria-label={label} tabIndex={tabIndex} />}
        >
          <MoreHorizontal aria-hidden />
        </MenuTrigger>
        <MenuContent align="end">{menuItems(groups, request)}</MenuContent>
      </Menu>
      <ConfirmHost pending={confirm.pending} onClose={() => confirm.setPending(null)} />
    </>
  )
}
