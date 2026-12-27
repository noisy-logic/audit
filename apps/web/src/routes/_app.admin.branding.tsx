import { t as tMacro } from "@lingui/core/macro"
import { Trans, useLingui } from "@lingui/react/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { createFileRoute, Link } from "@tanstack/react-router"
import { useRef, type FormEvent } from "react"
import { Button } from "@audit/ui/button.tsx"
import { Input } from "@audit/ui/input.tsx"
import { Label } from "@audit/ui/label.tsx"
import { SegmentedControl, SegmentedControlItem } from "@audit/ui/segmented-control.tsx"
import { Upload } from "lucide-react"
import { ErrorMessage, LoadingRows, PageHeader, SettingsCard } from "../components/feedback.tsx"
import { SaveActions, SaveStatus, useDraft } from "../components/settings/parts.tsx"
import { callApi } from "@audit/web-core/api"
import { keys, workspaceQuery } from "@audit/web-core/queries"
import { uploadBrandingLogo } from "@audit/web-core/upload"

export const Route = createFileRoute("/_app/admin/branding")({
  staticData: { crumb: () => ({ label: tMacro`Branding` }) },
  component: BrandingPage,
})

type Theme = "light" | "dark" | "system"

function BrandingPage() {
  const { t } = useLingui()
  const workspace = useQuery(workspaceQuery)

  return (
    <>
      <PageHeader
        title={t`Branding`}
        description={t`The logo, accent colour and default theme shown to everyone in the workspace.`}
      />
      {workspace.isPending ? (
        <LoadingRows rows={4} />
      ) : workspace.isError ? (
        <ErrorMessage error={workspace.error} onRetry={() => void workspace.refetch()} />
      ) : (
        <div className="space-y-6">
          <LogoCard name={workspace.data.name} logoFileId={workspace.data.logoFileId} />
          <AppearanceCard
            name={workspace.data.name}
            accent={workspace.data.settings.accentColor}
            theme={workspace.data.settings.defaultTheme}
          />
        </div>
      )}
    </>
  )
}

function LogoCard({
  name,
  logoFileId,
}: {
  readonly name: string
  readonly logoFileId: string | undefined
}) {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const input = useRef<HTMLInputElement>(null)
  const upload = useMutation({
    mutationFn: (file: File) => uploadBrandingLogo(file),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: keys.workspace })
      await queryClient.invalidateQueries({ queryKey: keys.session })
    },
  })

  return (
    <SettingsCard
      title={t`Logo`}
      description={t`The image that stands for the workspace.`}
      footerNote={
        upload.isPending
          ? t`Uploading…`
          : upload.isSuccess
            ? t`Logo updated.`
            : t`PNG, JPEG or WebP, up to 2 MB.`
      }
      footer={
        <Button
          type="button"
          variant="outline"
          disabled={upload.isPending}
          onClick={() => input.current?.click()}
        >
          <Upload aria-hidden="true" />
          {logoFileId === undefined ? t`Upload logo` : t`Replace logo`}
        </Button>
      }
    >
      <div className="flex items-center gap-4">
        <div className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-hairline bg-recessed">
          {logoFileId === undefined ? (
            <span aria-hidden="true" className="text-2xl font-semibold text-fg-muted">
              {name.charAt(0).toUpperCase()}
            </span>
          ) : (
            <img
              src={`/files/${logoFileId}`}
              alt={t`Current workspace logo`}
              className="size-full object-contain"
            />
          )}
        </div>
        <p className="text-fg-muted">
          {logoFileId === undefined
            ? t`No logo yet: the first letter of the name is used.`
            : t`A square image looks best.`}
        </p>
      </div>
      <Label htmlFor="brandLogo" className="sr-only">
        <Trans>Upload logo</Trans>
      </Label>
      <input
        ref={input}
        id="brandLogo"
        className="sr-only"
        tabIndex={-1}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        disabled={upload.isPending}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0]
          if (file !== undefined) upload.mutate(file)
          event.currentTarget.value = ""
        }}
      />
      {upload.error !== null && <ErrorMessage error={upload.error} />}
    </SettingsCard>
  )
}

function AppearanceCard({
  name,
  accent,
  theme,
}: {
  readonly name: string
  readonly accent: string
  readonly theme: Theme
}) {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const draft = useDraft({ accent, theme })

  const save = useMutation({
    mutationFn: (input: { readonly accent: string; readonly theme: Theme }) =>
      callApi((api) =>
        api.admin.updateBranding({
          payload: { name, accentColor: input.accent, defaultTheme: input.theme },
        }),
      ),
    onSuccess: async (_, sent) => {
      draft.saved(sent)
      await queryClient.invalidateQueries({ queryKey: keys.workspace })
      await queryClient.invalidateQueries({ queryKey: keys.session })
      await queryClient.invalidateQueries({ queryKey: keys.adminOverview })
    },
  })

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    save.mutate(draft.value)
  }

  return (
    <SettingsCard
      title={t`Workspace appearance`}
      description={
        <Trans>
          Applies to the app for everyone. People can still pick their own theme in{" "}
          <Link to="/settings/profile" className="text-link underline">
            their settings
          </Link>
          .
        </Trans>
      }
      onSubmit={onSubmit}
      footerNote={<SaveStatus dirty={draft.dirty} saved={save.isSuccess} failed={save.isError} />}
      footer={<SaveActions dirty={draft.dirty} pending={save.isPending} onDiscard={draft.reset} />}
    >
      <div className="space-y-2">
        <Label htmlFor="brandAccent">
          <Trans>Accent colour</Trans>
        </Label>
        <div className="flex items-center gap-2">
          <Input
            id="brandAccent"
            type="color"
            className="h-(--control-md) w-14 cursor-pointer p-1 max-md:h-11"
            value={draft.value.accent}
            onChange={(event) => draft.set({ accent: event.currentTarget.value })}
          />
          <span className="font-mono text-sm text-fg-muted uppercase">{draft.value.accent}</span>
        </div>
        <p id="brandAccentHelp" className="text-sm text-fg-muted">
          <Trans>Used sparingly: primary buttons, selection and focus.</Trans>
        </p>
      </div>
      <div className="space-y-2">
        <span id="brandThemeLabel" className="block font-medium">
          <Trans>Default theme</Trans>
        </span>
        <SegmentedControl
          aria-labelledby="brandThemeLabel"
          value={draft.value.theme}
          onValueChange={(value) => draft.set({ theme: value as Theme })}
        >
          <SegmentedControlItem value="light">{t`Light`}</SegmentedControlItem>
          <SegmentedControlItem value="dark">{t`Dark`}</SegmentedControlItem>
          <SegmentedControlItem value="system">{t`System`}</SegmentedControlItem>
        </SegmentedControl>
      </div>
      {save.error !== null && <ErrorMessage error={save.error} />}
    </SettingsCard>
  )
}
