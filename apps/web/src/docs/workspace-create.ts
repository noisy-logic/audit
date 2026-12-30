/**
 * New docs and folders of the workspace: a blank note in the open doc's folder, a note from a
 * template, a note in another project, today's daily note. The explorer's "New" menu and the quick
 * switcher offer them all; each opens the new note in a tab of its own.
 */
import type { DocId, EntityId, ProjectId, UserId } from "@audit/domain/ids"
import type { ProjectSummary } from "@audit/domain/projects/schema"
import { TEMPLATES, type Template } from "@audit/editor/templates"
import type { MenuEntry } from "@audit/kit/menu"
import { createItemMutation } from "@audit/web-core/docs/explorer-mutations"
import { dailySettingQuery, newDocHref, openDailyNoteMutation } from "@audit/web-core/docs/new-docs"
import { today } from "@audit/web-core/time"
import { requestPaneCommand } from "@audit/web-core/docs/pane-commands"
import { freeTitle, newItemParent, type ExplorerTree } from "@audit/web-core/docs/tree"
import { docHref } from "@audit/web-core/entity-links"
import { projectsQuery } from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/solid-query"
import CalendarDays from "lucide-solid/icons/calendar-days"
import FolderKanban from "lucide-solid/icons/folder-kanban"
import LayoutTemplate from "lucide-solid/icons/layout-template"
import { createSignal, type Accessor } from "solid-js"
import { projectRights } from "../projects/project-context.tsx"
import type { DocsScope } from "./scope.ts"
import { setOpenIntent } from "./scope.ts"

/** A project's name, or its address when the name is withheld. */
export const projectName = (project: ProjectSummary): string => project.name ?? project.slug ?? "…"

export const templateLabel = (id: Template["id"]): string => {
  switch (id) {
    case "meeting-notes":
      return t`Meeting notes`
    case "rfc":
      return t`RFC`
    case "decision-record":
      return t`Decision record`
    case "runbook":
      return t`Runbook`
    case "project-brief":
      return t`Project brief`
  }
}

/** What a new note may start from: a template, another project. */
export interface NewNote {
  readonly title?: string
  readonly parentId?: EntityId
  readonly template?: Template["id"]
  readonly project?: ProjectSummary
  /** Opens in the current tab instead of a new one. */
  readonly sameTab?: boolean
}

export const useDocCreation = (options: {
  readonly scope: DocsScope
  readonly writable: () => boolean
  readonly tree: Accessor<ExplorerTree | undefined>
  readonly activeDocId: Accessor<DocId | undefined>
  readonly person: UserId
  readonly split: Accessor<string | undefined>
  readonly go: (href: string) => void
}) => {
  const queryClient = useQueryClient()
  const create = useMutation(() => createItemMutation(queryClient))
  const daily = useMutation(() => openDailyNoteMutation(queryClient))
  const projects = useQuery(() => ({ ...projectsQuery, enabled: false }))
  /** Projects other than this one where the person may write. */
  const otherProjects = () =>
    (projects.data ?? queryClient.getQueryData(projectsQuery.queryKey) ?? []).filter(
      (project) => project.id !== options.scope.projectId && projectRights(project).write,
    )

  const createItem = async (
    kind: "doc" | "folder",
    parentId?: EntityId,
    title?: string,
  ): Promise<{ id: string; title: string } | undefined> => {
    const current = options.tree()
    const beside =
      current === undefined
        ? options.scope.scopeId
        : newItemParent(current, options.activeDocId() ?? null, options.scope.scopeId)
    // The Daily notes folder holds daily notes only: from one, a new item goes to the top level.
    const holder = current?.items.get(beside)
    const parent =
      parentId ?? (holder?.kind === "folder" && holder.node.daily ? options.scope.scopeId : beside)
    const base = kind === "doc" ? t`Untitled` : t`Untitled folder`
    const name = title ?? (current === undefined ? base : freeTitle(current, parent, base))
    try {
      const node = await create.mutateAsync({
        kind,
        parentId: parent,
        title: name,
        by: options.person,
      })
      return { id: node.id, title: node.title }
    } catch {
      return undefined
    }
  }

  const newNote = async (note: NewNote = {}) => {
    const project = note.project
    const title =
      note.title ?? (note.template === undefined ? undefined : templateLabel(note.template))
    const created = await createItem(
      "doc",
      project === undefined ? note.parentId : (project.id as EntityId),
      title,
    )
    if (created === undefined) return
    if (note.sameTab !== true) setOpenIntent("new-tab")
    const slug = project === undefined ? options.scope.projectSlug : project.slug
    const href = newDocHref(created.id, slug, note.template ?? null)
    const split = project === undefined ? options.split() : undefined
    options.go(
      split === undefined ? href : `${href}${href.includes("?") ? "&" : "?"}split=${split}`,
    )
    requestPaneCommand(created.id as DocId, note.title === undefined ? "title" : "focus")
  }

  const openDaily = (project?: { readonly id: ProjectId; readonly slug: string | null }) =>
    void daily.mutateAsync({ date: today(), projectId: project?.id }).then((doc) => {
      setOpenIntent("new-tab")
      options.go(docHref(doc.id, project?.slug ?? null))
      requestPaneCommand(doc.id, "focus")
    })

  // Whether the project keeps a shared daily note: asked once its menu first opens, not with the page.
  const [menuOpened, setMenuOpened] = createSignal(false)
  const projectDaily = useQuery(() => ({
    ...dailySettingQuery((options.scope.projectId ?? "") as ProjectId),
    enabled: menuOpened() && options.scope.projectId !== null,
  }))

  /** The explorer's "New" menu. */
  const newEntries = (): ReadonlyArray<MenuEntry> => [
    ...(options.writable()
      ? [
          {
            type: "submenu" as const,
            label: t`From a template`,
            icon: LayoutTemplate,
            entries: TEMPLATES.map((template) => ({
              label: templateLabel(template.id),
              onSelect: () => void newNote({ template: template.id }),
            })),
          },
        ]
      : []),
    ...(otherProjects().length === 0
      ? []
      : [
          {
            type: "submenu" as const,
            label: options.scope.projectId === null ? t`In a project` : t`In another project`,
            icon: FolderKanban,
            entries: otherProjects().map((project) => ({
              label: projectName(project),
              onSelect: () => void newNote({ project }),
            })),
          },
        ]),
    { type: "separator" as const },
    {
      label: t`Today's daily note`,
      icon: CalendarDays,
      shortcut: "Ctrl Shift D",
      onSelect: () => openDaily(),
    },
    // Last: it arrives a moment after the menu opens and moves nothing above it.
    // Not read while pending: that would suspend the explorer, menu and all.
    ...(!projectDaily.isPending &&
    projectDaily.data?.enabled === true &&
    options.scope.projectId !== null
      ? [
          {
            label: t`Today's project note`,
            icon: CalendarDays,
            onSelect: () =>
              openDaily({
                id: options.scope.projectId as ProjectId,
                slug: options.scope.projectSlug,
              }),
          },
        ]
      : []),
  ]

  return {
    createItem,
    newNote,
    openDaily: () => openDaily(),
    newEntries,
    otherProjects,
    menuOpened: () => setMenuOpened(true),
  }
}
