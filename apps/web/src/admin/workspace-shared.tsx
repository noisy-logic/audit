import type { Workspace, WorkspaceSettings } from "@audit/domain/identity/schema"
import { NumberField } from "@audit/kit/field"
import { callApi } from "@audit/web-core/api"
import { keys, workspaceQuery } from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import { type JSX } from "solid-js"
import { applyChange } from "../settings/frame.tsx"

/** Reads the workspace and offers a function that saves one change of its settings at once. */
export const useWorkspace = () => {
  const queryClient = useQueryClient()
  const workspace = useQuery(() => workspaceQuery)
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: keys.workspace }),
      queryClient.invalidateQueries({ queryKey: keys.session }),
    ])
  const save = (
    change: (current: Workspace) => Parameters<typeof updateWorkspace>[0],
    success = t`Saved`,
  ) => {
    const current = workspace.data
    if (current === undefined) return Promise.resolve(false)
    return applyChange(() => updateWorkspace(change(current)).then(refresh), success)
  }
  return { workspace, save, refresh }
}

export const updateWorkspace = (payload: {
  name?: string
  settings?: WorkspaceSettings
  signupPolicy?: Workspace["signupPolicy"]
  searchConfig?: Workspace["searchConfig"]
}) => callApi((api) => api.workspace.update({ payload }))

/** A number of days saved with its section's Save. */
export const DaysRow = (props: {
  label: string
  description?: JSX.Element
  value: number | null
  min: number
  max: number
  error?: string | undefined
  onInput: (value: number | null) => void
}) => (
  <div class="px-4 py-3">
    <NumberField
      label={props.label}
      help={props.description}
      error={props.error}
      class="sm:max-w-md"
      value={props.value ?? undefined}
      min={props.min}
      max={props.max}
      onChange={(value) => props.onInput(Number.isFinite(value) ? value : null)}
    />
  </div>
)
