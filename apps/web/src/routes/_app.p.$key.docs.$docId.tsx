import { createFileRoute } from "@tanstack/react-router"
import type { DocId } from "@audit/domain/ids"
import { WithProject } from "../components/list/with-project.tsx"
import { DocsWorkspace } from "../components/docs/docs-page.tsx"
import { docSearch } from "@audit/web-core/docs/route-search"

export const Route = createFileRoute("/_app/p/$key/docs/$docId")({
  validateSearch: docSearch,
  staticData: { fullBleed: true },
  component: ProjectDocPage,
})

function ProjectDocPage() {
  const { key, docId } = Route.useParams()
  const { template, split, heading, anchor, comment } = Route.useSearch()
  const navigate = Route.useNavigate()
  return (
    <WithProject projectKey={key}>
      {(project) => (
        <DocsWorkspace
          projectId={project.id}
          projectKey={key}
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
      )}
    </WithProject>
  )
}
