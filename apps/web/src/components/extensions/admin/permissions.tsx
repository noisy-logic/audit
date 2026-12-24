import { useLingui } from "@lingui/react/macro"
import type { ComponentPermission } from "@audit/domain/components/manifest"

/** What a manifest's permissions say the component does, as a list for the owner. */
export function PermissionList({
  permissions,
}: {
  readonly permissions: ReadonlyArray<ComponentPermission>
}) {
  const { t } = useLingui()
  const labels: Record<ComponentPermission, string> = {
    "members.read": t`Reads names, emails and roles of members`,
    "content.read": t`Reads projects, tasks, docs, chats or events`,
    "content.write": t`Creates or changes projects, tasks, docs, chats or events`,
    network: t`Contacts other servers`,
    secrets: t`Keeps passwords or tokens, encrypted`,
    notifications: t`Sends notifications`,
    media: t`Uses the camera, microphone or screen in the browser`,
  }
  if (permissions.length === 0) {
    return <p className="text-sm text-fg-muted">{t`Its author lists nothing it does.`}</p>
  }
  return (
    <ul className="list-disc space-y-0.5 ps-5 text-sm">
      {permissions.map((permission) => (
        <li key={permission}>{labels[permission]}</li>
      ))}
    </ul>
  )
}
