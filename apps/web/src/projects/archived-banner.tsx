import type { ProjectId } from "@audit/domain/ids"
import type { ProjectSummary } from "@audit/domain/projects/schema"
import { Banner } from "@audit/kit/banner"
import { Button } from "@audit/kit/button"
import { unarchiveProject } from "@audit/web-core/actions/projects"
import { t } from "@lingui/core/macro"
import { useQueryClient } from "@tanstack/solid-query"
import { Show } from "solid-js"
import { projectRights } from "./project-context.tsx"

/** An archived project's notice over its board or list; its managers restore it from there. */
export const ArchivedBanner = (props: { project: ProjectSummary; children: string }) => {
  const queryClient = useQueryClient()
  return (
    <Show when={props.project.status === "archived"}>
      <div class="px-4 pt-3 md:px-8 lg:px-10">
        <Banner
          tone="info"
          title={t`This project is archived`}
          action={
            <Show when={projectRights(props.project).manage}>
              <Button
                size="sm"
                onClick={() => unarchiveProject(queryClient, props.project.id as ProjectId)}
              >
                {t`Restore`}
              </Button>
            </Show>
          }
        >
          {props.children}
        </Banner>
      </div>
    </Show>
  )
}
