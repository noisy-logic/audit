import { plural, t } from "@lingui/core/macro"
import type { ProjectId } from "@audit/domain/ids"
import type { QueryClient } from "@tanstack/query-core"
import { callApi } from "../api.ts"
import { invalidateProject } from "../projects/invalidate.ts"
import { keys } from "../queries.ts"
import { toast } from "../toast.ts"
import { type ActionContext, absoluteHref, copyText, done, go, runAction } from "./run.ts"
import type { ActionGroup, EntityAction, TargetOf } from "./types.ts"

/** A view a feature adds to every project (`registerWebFeature`, `projectViews`). */
export interface ProjectView {
  /** The action's id, and the path under the project: `/p/<slug>/<id>`. */
  readonly id: string
  /** Translated when called. */
  readonly label: () => string
  /** Listed right after the view with this id; before Settings without one. */
  readonly after?: string
}

let featureViews: ReadonlyArray<ProjectView> = []

/**
 * Adds a feature's project views until the returned function is called.
 * `registerWebFeature` calls it.
 */
export const registerProjectViews = (views: ReadonlyArray<ProjectView>): (() => void) => {
  featureViews = [...featureViews, ...views]
  return () => {
    featureViews = featureViews.filter((view) => !views.includes(view))
  }
}

/** Brings an archived project back and says so; a refusal becomes an error notice. */
export const unarchiveProject = (
  queryClient: QueryClient,
  projectId: ProjectId,
  said = t`Project restored`,
): void =>
  runAction(() => callApi((api) => api.projects.unarchive({ params: { projectId } })), {
    invalidate: () => invalidateProject(queryClient, projectId),
    after: () => done(said),
  })

/** Says a project was archived, with Undo, which brings it back at once. */
export const projectArchivedNotice = (queryClient: QueryClient, projectId: ProjectId): void =>
  toast({
    title: t`Project archived`,
    tone: "success",
    action: {
      label: t`Undo`,
      onClick: () => unarchiveProject(queryClient, projectId, t`Project unarchived`),
    },
  })

export const projectActions = (
  context: ActionContext,
  target: TargetOf<"project">,
): ReadonlyArray<ActionGroup> => {
  const { queryClient } = context
  const { project } = target
  const projectId = project.id as ProjectId
  // Someone who may only know the project exists sees no name and no address, and acts on neither.
  const { name, slug } = project
  if (name === null || slug === null) return []
  const archived = project.status === "archived"
  const address = `/p/${slug}`
  const href = `${address}/board`
  const invalidate = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: keys.projects }),
      queryClient.invalidateQueries({ queryKey: keys.adminProjects }),
    ])

  const lifecycle: ActionGroup =
    project.status === "deleted"
      ? [
          {
            id: "restore",
            label: t`Restore`,
            icon: "rotate-ccw",
            run: () =>
              runAction(() => callApi((api) => api.projects.restore({ params: { projectId } })), {
                invalidate,
                after: () => done(t`Project restored`),
              }),
          },
        ]
      : [
          {
            id: "archive",
            label: archived ? t`Unarchive` : t`Archive`,
            icon: archived ? "archive-restore" : "archive",
            confirm: archived
              ? undefined
              : {
                  title: t`Archive “${name}”?`,
                  description: t`The project becomes read-only.`,
                  confirmLabel: t`Archive`,
                },
            run: () =>
              runAction(
                () =>
                  archived
                    ? callApi((api) => api.projects.unarchive({ params: { projectId } }))
                    : callApi((api) => api.projects.archive({ params: { projectId } })),
                {
                  invalidate,
                  after: async () => {
                    await invalidateProject(queryClient, projectId)
                    if (archived) done(t`Project unarchived`)
                    else projectArchivedNotice(queryClient, projectId)
                  },
                },
              ),
          },
          {
            id: "delete",
            label: t`Delete`,
            icon: "trash-2",
            variant: "destructive",
            confirm: {
              title: t`Delete “${name}”?`,
              // The address and size tell it from another project of the same name.
              description: plural(project.activity?.openTaskCount ?? 0, {
                one: `${address} · # open task. The project and its tasks and docs are removed.`,
                other: `${address} · # open tasks. The project and its tasks and docs are removed.`,
              }),
              confirmLabel: t`Delete`,
              typeToConfirm: name,
            },
            // `onDeleted` runs in the request: the refetched project list drops this project's
            // row (and its menu) before the caches are refreshed.
            run: () =>
              runAction(
                async () => {
                  await callApi((api) =>
                    api.projects.delete({ params: { projectId }, payload: { confirm: name } }),
                  )
                  done(t`Project deleted`)
                  target.onDeleted?.()
                },
                { invalidate },
              ),
          },
        ]

  const view = (id: string, label: string): EntityAction => {
    const page = `/p/${slug}/${id}`
    return { id, label, href: page, run: () => go(context, page) }
  }
  const views: Array<EntityAction> = [
    view("board", t`Board`),
    view("list", t`List`),
    view("docs", t`Docs`),
  ]
  for (const feature of featureViews) {
    const anchor = views.findIndex((other) => other.id === feature.after)
    views.splice(anchor === -1 ? views.length : anchor + 1, 0, view(feature.id, feature.label()))
  }

  return [
    [...views, view("settings", t`Settings`)],
    [
      {
        id: "copy-link",
        label: t`Copy link`,
        icon: "copy",
        run: () => copyText(absoluteHref(href), t`Link copied`),
      },
    ],
    lifecycle,
  ]
}
