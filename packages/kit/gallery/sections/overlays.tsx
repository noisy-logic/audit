import Archive from "lucide-solid/icons/archive"
import Copy from "lucide-solid/icons/copy"
import Ellipsis from "lucide-solid/icons/ellipsis"
import Link2 from "lucide-solid/icons/link"
import Pencil from "lucide-solid/icons/pencil"
import Share from "lucide-solid/icons/share-2"
import Trash from "lucide-solid/icons/trash"
import UserPlus from "lucide-solid/icons/user-plus"
import { createSignal } from "solid-js"
import { Button, IconButton } from "../../src/button.tsx"
import { ConfirmDialog, Dialog, TypedConfirmDialog } from "../../src/dialog.tsx"
import { Field, Input } from "../../src/field.tsx"
import { Menu, ContextMenu, type MenuEntry } from "../../src/menu.tsx"
import { Popover } from "../../src/popover.tsx"
import { Select } from "../../src/select.tsx"
import { DefinitionList } from "../../src/settings.tsx"
import { BottomSheet, SidePanel } from "../../src/sheet.tsx"
import { toast } from "../../src/toast.tsx"
import { Tooltip } from "../../src/tooltip.tsx"
import { button, iconButton, item } from "../../src/recipes.ts"
import { statuses } from "../data.ts"
import { GalleryPage, Specimen, State } from "../specimen.tsx"

export const Overlays = () => {
  const [sort, setSort] = createSignal("updated")
  const [showDone, setShowDone] = createSignal(true)
  const [dialog, setDialog] = createSignal(false)
  const [confirm, setConfirm] = createSignal(false)
  const [typed, setTyped] = createSignal(false)
  const [panel, setPanel] = createSignal(false)
  const [sheet, setSheet] = createSignal(false)
  const entries = (): ReadonlyArray<MenuEntry> => [
    {
      label: "Edit",
      icon: Pencil,
      shortcut: "E",
      onSelect: () => toast({ title: "Editing WEB-128" }),
    },
    {
      label: "Copy link",
      icon: Link2,
      shortcut: "C U",
      onSelect: () => toast({ title: "Link copied", tone: "success" }),
    },
    { label: "Duplicate", icon: Copy, onSelect: () => {} },
    {
      type: "submenu",
      label: "Move to",
      icon: Share,
      entries: [
        { label: "Website", onSelect: () => {} },
        { label: "Platform", onSelect: () => {} },
        { label: "Growth", onSelect: () => {} },
      ],
    },
    { type: "separator" },
    {
      type: "group",
      label: "View",
      entries: [
        { type: "checkbox", label: "Show done tasks", checked: showDone(), onChange: setShowDone },
        {
          type: "radio",
          value: sort(),
          onChange: setSort,
          options: [
            { value: "updated", label: "Sort by last update" },
            { value: "due", label: "Sort by due date" },
          ],
        },
      ],
    },
    { type: "separator" },
    { label: "Archive", icon: Archive, disabled: true, onSelect: () => {} },
    { label: "Delete", icon: Trash, danger: true, onSelect: () => setConfirm(true) },
  ]
  return (
    <GalleryPage
      title="Overlays"
      description="Every menu is drawn from the same entries; dialogs are layered and become sheets on phones."
    >
      <Specimen title="Tooltip and popover">
        <State label="Tooltip on an icon button (hover or focus)">
          <IconButton label="Invite people" icon={UserPlus} variant="secondary" shortcut="I" />
          <Tooltip
            content="Last synced 2 minutes ago"
            trigger={(trigger) => (
              <button {...trigger} type="button" class={button("ghost", "sm")}>
                Synced
              </button>
            )}
          />
        </State>
        <State label="Popover">
          <Popover
            title="Share WEB-128"
            trigger={(trigger) => (
              <button {...trigger} type="button" class={button("secondary")}>
                Share
              </button>
            )}
          >
            <div class="flex w-72 max-w-full flex-col gap-3">
              <Field label="Invite by email">
                <Input placeholder="name@company.com" />
              </Field>
              <Button variant="primary" class="self-end">
                Send invite
              </Button>
            </div>
          </Popover>
        </State>
      </Specimen>
      <Specimen title="Menu and context menu" note="Same entries, same look">
        <State label="Dropdown: icons, shortcuts, submenu, checks, danger">
          <Menu
            entries={entries()}
            trigger={(trigger) => (
              <button {...trigger} type="button" class={button("secondary")}>
                Actions
              </button>
            )}
          />
          <Menu
            entries={entries()}
            placement="bottom-end"
            trigger={(trigger) => (
              <button
                {...trigger}
                type="button"
                aria-label="More actions"
                class={iconButton("ghost")}
              >
                <Ellipsis size={16} aria-hidden="true" />
              </button>
            )}
          />
        </State>
        <State label="Context menu: right click, long press or Shift+F10" stack>
          <ContextMenu
            entries={entries()}
            class="flex h-24 w-full items-center justify-center rounded-lg border border-dashed border-control text-base text-fg-subtle"
          >
            Right-click this task card
          </ContextMenu>
        </State>
      </Specimen>
      <Specimen title="Dialogs" note="Short tasks only; sheets below 768 px">
        <State label="Form dialog">
          <Button onClick={() => setDialog(true)}>Rename project</Button>
        </State>
        <State label="Confirmation">
          <Button variant="secondary-destructive" onClick={() => setConfirm(true)}>
            Delete task
          </Button>
        </State>
        <State label="Typed-name confirmation">
          <Button variant="destructive" onClick={() => setTyped(true)}>
            Delete project
          </Button>
        </State>
      </Specimen>
      <Specimen title="Side panel, bottom sheet and toasts">
        <State label="Side panel (a sheet on phones)">
          <Button onClick={() => setPanel(true)}>Open WEB-128</Button>
        </State>
        <State label="Bottom sheet">
          <Button onClick={() => setSheet(true)}>Task actions</Button>
        </State>
        <State label="Toasts">
          <Button onClick={() => toast({ title: "Settings saved", tone: "success" })}>
            Success
          </Button>
          <Button
            onClick={() =>
              toast({
                title: "Task archived",
                description: "WEB-128 moved to the archive.",
                action: { label: "Undo", onClick: () => {} },
              })
            }
          >
            With undo
          </Button>
          <Button
            onClick={() =>
              toast({
                title: "Could not reach the server",
                description: "Your changes are kept and will be sent when it is back.",
                tone: "danger",
                persistent: true,
              })
            }
          >
            Error
          </Button>
        </State>
      </Specimen>
      <Dialog
        open={dialog()}
        onOpenChange={setDialog}
        title="Rename project"
        description="The key stays the same, so links keep working."
        footer={
          <>
            <Button onClick={() => setDialog(false)}>Cancel</Button>
            <Button variant="primary" onClick={() => setDialog(false)}>
              Save
            </Button>
          </>
        }
      >
        <div class="flex flex-col gap-4">
          <Field label="Name">
            <Input value="Website relaunch" />
          </Field>
          <Select label="Default status" options={statuses} value="todo" />
        </div>
      </Dialog>
      <ConfirmDialog
        open={confirm()}
        onOpenChange={setConfirm}
        title="Delete WEB-128?"
        description="The task and its 4 comments are deleted for everyone. This cannot be undone."
        confirmLabel="Delete task"
        danger
        onConfirm={() => {
          toast({ title: "Task deleted" })
        }}
      />
      <TypedConfirmDialog
        open={typed()}
        onOpenChange={setTyped}
        title="Delete Website relaunch?"
        description="Its 128 tasks, 12 documents and all files are deleted. Members lose access at once."
        confirmLabel="Delete project"
        name="website-relaunch"
        onConfirm={() => {
          toast({ title: "Project deleted" })
        }}
      />
      <SidePanel
        open={panel()}
        onOpenChange={setPanel}
        title="WEB-128 Move the pricing table to the new grid"
        actions={<IconButton label="Copy link" icon={Link2} size="sm" />}
      >
        <DefinitionList
          items={[
            { term: "Status", value: "In progress" },
            { term: "Assignee", value: "Chen Wei" },
            { term: "Due", value: "14 March 2026" },
            { term: "Project", value: "Website" },
          ]}
        />
        <p class="mt-4 text-base text-fg">
          The pricing table still uses the old 12-column grid. Move it to the new layout and check
          the plan cards at 320 px.
        </p>
      </SidePanel>
      <BottomSheet open={sheet()} onOpenChange={setSheet} title="WEB-128">
        <ul class="flex flex-col">
          <li>
            <button type="button" class={item} onClick={() => setSheet(false)}>
              <Pencil size={16} aria-hidden="true" class="text-fg-subtle" />
              Edit
            </button>
          </li>
          <li>
            <button type="button" class={item} onClick={() => setSheet(false)}>
              <Link2 size={16} aria-hidden="true" class="text-fg-subtle" />
              Copy link
            </button>
          </li>
          <li>
            <button type="button" class={`${item} text-danger`} onClick={() => setSheet(false)}>
              <Trash size={16} aria-hidden="true" />
              Delete
            </button>
          </li>
        </ul>
      </BottomSheet>
    </GalleryPage>
  )
}
