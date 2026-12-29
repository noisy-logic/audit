import Archive from "lucide-solid/icons/archive"
import ChevronDown from "lucide-solid/icons/chevron-down"
import Copy from "lucide-solid/icons/copy"
import Download from "lucide-solid/icons/download"
import Ellipsis from "lucide-solid/icons/ellipsis"
import Pencil from "lucide-solid/icons/pencil"
import Plus from "lucide-solid/icons/plus"
import Settings from "lucide-solid/icons/settings"
import Trash from "lucide-solid/icons/trash"
import { For } from "solid-js"
import { Button, IconButton, Link, LinkButton } from "../../src/button.tsx"
import { SplitButton } from "../../src/split-button.tsx"
import type { ButtonVariant, Size } from "../../src/recipes.ts"
import { toast } from "../../src/toast.tsx"
import { GalleryPage, Specimen, State } from "../specimen.tsx"

const variants: ReadonlyArray<{ variant: ButtonVariant; label: string }> = [
  { variant: "primary", label: "Create project" },
  { variant: "secondary", label: "Export" },
  { variant: "outline", label: "Filter" },
  { variant: "ghost", label: "Cancel" },
  { variant: "destructive", label: "Delete" },
  { variant: "secondary-destructive", label: "Remove member" },
]

const sizes: ReadonlyArray<Size> = ["xs", "sm", "base", "lg"]

export const Actions = () => (
  <GalleryPage
    title="Actions"
    description="Buttons, icon buttons, split buttons and links. Hover fills are instant; presses scale to 98 %."
  >
    <Specimen
      title="Button variants"
      note="Neutral is white with a ring; primary is a gradient with an inner highlight"
    >
      <For each={variants}>
        {(entry) => (
          <State label={entry.variant}>
            <Button variant={entry.variant}>{entry.label}</Button>
            <Button variant={entry.variant} icon={entry.variant === "destructive" ? Trash : Plus}>
              {entry.label}
            </Button>
            <Button variant={entry.variant} disabled>
              Disabled
            </Button>
          </State>
        )}
      </For>
    </Specimen>
    <Specimen title="Button sizes" note="20 · 26 · 36 · 40 px">
      <For each={sizes}>
        {(size) => (
          <State label={size}>
            <Button size={size} variant="primary" icon={Plus}>
              New task
            </Button>
            <Button size={size} icon={Download}>
              Export
            </Button>
            <IconButton size={size} label="More actions" icon={Ellipsis} variant="secondary" />
          </State>
        )}
      </For>
      <State label="Loading keeps the width">
        <Button variant="primary" loading>
          Saving
        </Button>
        <Button loading>Exporting</Button>
      </State>
      <State label="Disclosure">
        <Button trailing={ChevronDown}>Sort by</Button>
      </State>
    </Specimen>
    <Specimen title="Icon buttons" note="Every one has a name, shown as a tooltip">
      <State label="Ghost">
        <IconButton label="Edit" icon={Pencil} />
        <IconButton label="Copy link" icon={Copy} shortcut="C U" />
        <IconButton label="Archive" icon={Archive} />
        <IconButton label="Delete" icon={Trash} variant="secondary-destructive" />
      </State>
      <State label="Secondary">
        <IconButton label="Settings" icon={Settings} variant="secondary" />
        <IconButton label="Settings" icon={Settings} variant="secondary" size="sm" />
        <IconButton label="Settings" icon={Settings} variant="secondary" disabled />
      </State>
    </Specimen>
    <Specimen title="Split button">
      <State label="Secondary">
        <SplitButton
          onClick={() => toast({ title: "Exported 128 tasks", tone: "success" })}
          menuLabel="More export formats"
          icon={Download}
          entries={[
            { label: "Export as CSV", onSelect: () => toast({ title: "Exported as CSV" }) },
            {
              label: "Export as Markdown",
              onSelect: () => toast({ title: "Exported as Markdown" }),
            },
            { type: "separator" },
            { label: "Schedule an export…", onSelect: () => {} },
          ]}
        >
          Export
        </SplitButton>
      </State>
      <State label="Primary">
        <SplitButton
          variant="primary"
          onClick={() => toast({ title: "Task created" })}
          menuLabel="More ways to create"
          icon={Plus}
          entries={[
            { label: "Task from a template", onSelect: () => {} },
            { label: "Import from CSV", onSelect: () => {} },
          ]}
        >
          New task
        </SplitButton>
      </State>
      <State label="Disabled">
        <SplitButton onClick={() => {}} menuLabel="More" entries={[]} disabled>
          Publish
        </SplitButton>
      </State>
    </Specimen>
    <Specimen title="Links">
      <State label="Inline">
        <p class="text-base text-fg">
          Read the <Link href="#/foundations">token reference</Link> before adding a colour.
        </p>
      </State>
      <State label="External">
        <p class="text-base text-fg">
          Keyboard behaviour follows the{" "}
          <Link href="https://www.w3.org/WAI/ARIA/apg/" external>
            ARIA patterns
          </Link>
          .
        </p>
      </State>
      <State label="Link as a button">
        <LinkButton href="#/table" icon={Settings}>
          Open settings
        </LinkButton>
      </State>
    </Specimen>
  </GalleryPage>
)
