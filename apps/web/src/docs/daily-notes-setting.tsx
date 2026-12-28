/**
 * A project's shared daily note, on or off, in its settings. On, the project's docs offer
 * "Today's project note": one note a day that everyone in the project writes in.
 */
import type { ProjectId } from "@audit/domain/ids"
import { Switch } from "@audit/kit/choice"
import { SettingsRow, SettingsSection } from "@audit/kit/settings"
import { callApi } from "@audit/web-core/api"
import { dailySettingQuery } from "@audit/web-core/docs/new-docs"
import { t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import { applyChange } from "../settings/frame.tsx"

export const DailyNotesSetting = (props: { readonly projectId: ProjectId }) => {
  const queryClient = useQueryClient()
  const setting = useQuery(() => dailySettingQuery(props.projectId))
  const change = (enabled: boolean) =>
    void applyChange(
      () =>
        callApi((api) =>
          api.docs.setDailySetting({
            params: { projectId: props.projectId },
            payload: { enabled },
          }),
        ).then((saved) =>
          queryClient.setQueryData(dailySettingQuery(props.projectId).queryKey, saved),
        ),
      t`Saved`,
    )
  return (
    <SettingsSection
      title={t`Daily notes`}
      description={t`A note for each day, in the project's Daily notes folder.`}
    >
      <SettingsRow
        label={t`Keep a shared project daily note`}
        description={t`The project's docs offer Today's project note, which everyone in it can write in.`}
      >
        <Switch
          label={t`Keep a shared project daily note`}
          hideLabel
          checked={!setting.isPending && setting.data?.enabled === true}
          disabled={setting.isPending}
          onChange={change}
        />
      </SettingsRow>
    </SettingsSection>
  )
}
