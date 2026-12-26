/**
 * A component's settings panel: `user` under Settings for the person reading it, `workspace` in
 * the admin console for everyone. The manifest's `contributes.settings` lists which it has.
 */
import { useLingui } from "@lingui/react/macro"
import { useQuery } from "@tanstack/react-query"
import { Settings } from "lucide-react"
import { useState } from "react"
import { enabledComponentsQuery } from "@audit/web-core/extensions/enabled"
import { EmptyState, LoadingRows, PageHeader } from "../feedback.tsx"
import { ComponentFrame } from "./frame.tsx"

export function ComponentSettings({
  componentId,
  panel,
}: {
  readonly componentId: string
  readonly panel: "user" | "workspace"
}) {
  const { t } = useLingui()
  const enabled = useQuery(enabledComponentsQuery)
  const component = enabled.data?.find((candidate) => candidate.id === componentId)
  const [seen, setSeen] = useState<string | null>(null)
  if (component !== undefined && seen !== component.name) setSeen(component.name)

  if (enabled.isPending) return <LoadingRows />
  if (component === undefined || !(component.contributes.settings ?? []).includes(panel)) {
    // "Turned off" only when it was here and went; an enabled component without this panel is a
    // page that does not exist.
    const name = component === undefined ? seen : null
    return (
      <EmptyState
        icon={Settings}
        title={name === null ? t`No such settings` : t`${name} was turned off`}
        description={
          name === null
            ? t`No enabled component has these settings.`
            : t`The workspace owner turned this component off while you had it open.`
        }
      />
    )
  }
  return (
    <>
      <PageHeader
        title={component.name}
        description={
          panel === "user"
            ? t`Your own settings for ${component.name}.`
            : t`Settings of ${component.name} for everyone in the workspace.`
        }
      />
      <ComponentFrame
        key={component.web}
        component={component}
        className="space-y-6"
        render={(web) => {
          const Panel = web.settings?.[panel]
          if (Panel === undefined) {
            throw new Error(
              panel === "user"
                ? t`Its web module has no personal settings panel.`
                : t`Its web module has no workspace settings panel.`,
            )
          }
          return <Panel />
        }}
      />
    </>
  )
}
