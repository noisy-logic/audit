import { t } from "@lingui/core/macro"
import type { ProjectId } from "@audit/domain/ids"
import { callApi } from "../api.ts"
import { invalidateProject } from "../projects/invalidate.ts"
import { keys } from "../queries.ts"
import { type ActionContext, absoluteHref, copyText, done, go, runAction } from "./run.ts"
import type { ActionGroup, TargetOf } from "./types.ts"

export const projectActions = (
  context: ActionContext,
  target: TargetOf<"project">,
): ReadonlyArray<ActionGroup> => {
  const { queryClient } = context
  const { project } = target
  const projectId = project.id as ProjectId
  const key = project.key
  const archived = project.status === "archived"
  const href = `/p/${key}/board`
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
                  title: t`Archive “${project.name}”?`,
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
                    done(archived ? t`Project unarchived` : t`Project archived`)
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
              title: t`Delete “${project.name}”?`,
              description: t`The project and its tasks and docs are removed.`,
              confirmLabel: t`Delete`,
              typeToConfirm: key,
            },
            // `onDeleted` runs in the request: the refetched project list drops this project's
            // row (and its menu) before the caches are refreshed.
            run: () =>
              runAction(
                async () => {
                  await callApi((api) =>
                    api.projects.delete({ params: { projectId }, payload: { confirm: key } }),
                  )
                  done(t`Project deleted`)
                  target.onDeleted?.()
                },
                { invalidate },
              ),
          },
        ]

  return [
    [
      { id: "board", label: t`Board`, run: () => go(context, `/p/${key}/board`) },
      { id: "list", label: t`List`, run: () => go(context, `/p/${key}/list`) },
      { id: "docs", label: t`Docs`, run: () => go(context, `/p/${key}/docs`) },
      { id: "calendar", label: t`Calendar`, run: () => go(context, `/p/${key}/calendar`) },
      { id: "settings", label: t`Settings`, run: () => go(context, `/p/${key}/settings`) },
    ],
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
