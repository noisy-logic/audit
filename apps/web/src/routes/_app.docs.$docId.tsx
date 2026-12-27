import { useQuery } from "@tanstack/react-query"
import { createFileRoute, Navigate } from "@tanstack/react-router"
import type { DocId } from "@audit/domain/ids"
import { DocsWorkspace } from "../components/docs/docs-page.tsx"
import { docSearch } from "@audit/web-core/docs/route-search"
import { docQuery } from "@audit/web-core/docs/queries"
import { projectsQuery } from "@audit/web-core/queries"

export const Route = createFileRoute("/_app/docs/$docId")({
  validateSearch: docSearch,
  staticData: { fullBleed: true },
  component: WorkspaceDocPage,
})

function WorkspaceDocPage() {
  const { docId } = Route.useParams()
  const { template, split, heading, anchor, comment } = Route.useSearch()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  // A project's doc has its own address under the project: one URL per doc, with the project's
  // sidebar and tree around it.
  const doc = useQuery(docQuery(docId as DocId))
  const projects = useQuery({ ...projectsQuery, enabled: doc.data?.projectId != null })
  const projectKey =
    doc.data?.projectId == null
      ? undefined
      : projects.data?.find((project) => project.id === doc.data?.projectId)?.key
  if (projectKey !== undefined)
    return (
      <Navigate
        to="/p/$key/docs/$docId"
        params={{ key: projectKey, docId }}
        search={search}
        replace
      />
    )
  return (
    <DocsWorkspace
      projectId={null}
      projectKey={null}
      docId={docId as DocId}
      template={template}
      onTemplateDone={() =>
        void navigate({
          search: (prev) => ({ ...prev, template: undefined }),
          replace: true,
          resetScroll: false,
        })
      }
      heading={heading}
      // Clearing the jump target must keep the scroll the jump just made.
      onHeadingDone={() =>
        void navigate({
          search: (prev) => ({ ...prev, heading: undefined }),
          replace: true,
          resetScroll: false,
        })
      }
      anchor={anchor}
      comment={comment}
      onCommentDone={() =>
        void navigate({
          search: (prev) => ({ ...prev, comment: undefined }),
          replace: true,
          resetScroll: false,
        })
      }
      onAnchorDone={() =>
        void navigate({
          search: (prev) => ({ ...prev, anchor: undefined }),
          replace: true,
          resetScroll: false,
        })
      }
      split={split as DocId | undefined}
      onSplitChange={(next) => void navigate({ search: (prev) => ({ ...prev, split: next }) })}
    />
  )
}
