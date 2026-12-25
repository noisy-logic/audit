import { useLingui } from "@lingui/react/macro"
import { t as tMacro } from "@lingui/core/macro"
import { createFileRoute } from "@tanstack/react-router"
import { CalendarWorkspace } from "../components/calendar/calendar-workspace.tsx"
import { parseCalendarSearch } from "../components/calendar/calendar-search.ts"
import { PageBody } from "../components/feedback.tsx"

export const Route = createFileRoute("/_app/calendar")({
  validateSearch: parseCalendarSearch,
  staticData: { crumb: () => ({ label: tMacro`Calendar` }) },
  component: CalendarPage,
})

function CalendarPage() {
  const { t } = useLingui()
  const { me } = Route.useRouteContext()
  const { new: newRequest, event: eventParam, date, view } = Route.useSearch()
  const navigate = Route.useNavigate()
  return (
    <PageBody width="fill" className="min-h-0">
      <CalendarWorkspace
        scope={{ kind: "all" }}
        title={t`Calendar`}
        timezone={me.timezone}
        userId={me.userId}
        newRequest={newRequest}
        eventParam={eventParam}
        location={{ date, view }}
        onLocationChange={(next) =>
          void navigate({ search: (prev) => ({ ...prev, ...next }), replace: true })
        }
        onEventParamDone={() =>
          void navigate({ search: (prev) => ({ ...prev, event: undefined }), replace: true })
        }
        onNewRequestDone={() =>
          void navigate({ search: (prev) => ({ ...prev, new: undefined }), replace: true })
        }
      />
    </PageBody>
  )
}
