import { Trans, useLingui } from "@lingui/react/macro"
import { useNavigate } from "@tanstack/react-router"
import { useState, type FormEvent } from "react"
import type { ProjectDetail } from "@audit/domain/projects/schema"
import { Button } from "@audit/ui/button.tsx"
import { useProjectActions } from "../actions/project-actions.ts"
import { SettingsCard } from "../feedback.tsx"
import { TextField } from "../form.tsx"

export function LifecycleSection({ project }: { readonly project: ProjectDetail }) {
  const { t } = useLingui()
  const navigate = useNavigate()
  const [confirmKey, setConfirmKey] = useState("")
  const archived = project.status === "archived"
  const actions = useProjectActions({
    kind: "project",
    project,
    onDeleted: () => {
      void navigate({ to: "/" })
    },
  }).flat()
  const toggleArchive = actions.find((action) => action.id === "archive")
  const removeProject = actions.find((action) => action.id === "delete")

  const onDelete = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (confirmKey === project.key) removeProject?.run?.()
  }

  return (
    <>
      <SettingsCard
        title={archived ? t`Archived` : t`Archive`}
        description={
          archived
            ? t`This project is read-only. Unarchive it to allow changes again.`
            : t`Archived projects are read-only for everyone.`
        }
      >
        <div>
          <Button variant="outline" onClick={() => toggleArchive?.run?.()}>
            {archived ? <Trans>Unarchive project</Trans> : <Trans>Archive project</Trans>}
          </Button>
        </div>
      </SettingsCard>

      <SettingsCard
        tone="danger"
        title={t`Delete project`}
        description={t`Deleting removes the project, its boards and tasks. Type the project key to confirm.`}
        onSubmit={onDelete}
        footer={
          <Button type="submit" variant="destructive-solid" disabled={confirmKey !== project.key}>
            <Trans>Delete project</Trans>
          </Button>
        }
      >
        <TextField
          name="confirm-key"
          width="xs"
          label={t`Type ${project.key} to confirm`}
          autoComplete="off"
          value={confirmKey}
          onChange={(event) => setConfirmKey(event.target.value)}
        />
      </SettingsCard>
    </>
  )
}
