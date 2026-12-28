/**
 * Imports an Obsidian vault `.zip`: uploads it, follows the import's progress, then shows what was
 * imported and every issue, with a way to open the folder it became.
 */
import type { ImportIssue, ImportIssueCode } from "@audit/domain/docs/schema"
import {
  VAULT_MAX_DEPTH,
  VAULT_MAX_ENTRIES,
  VAULT_MAX_NOTES,
  VAULT_MAX_ZIP_BYTES,
  type VaultImport,
  type VaultImportFailure,
  type VaultImportPhase,
  type VaultImportReport,
} from "@audit/domain/docs/vault"
import type { EntityId } from "@audit/domain/ids"
import { Button } from "@audit/kit/button"
import { Dialog } from "@audit/kit/dialog"
import { callApi } from "@audit/web-core/api"
import { folderHref } from "@audit/web-core/entity-links"
import { errorKind } from "@audit/web-core/errors"
import { uploadVault } from "@audit/web-core/upload"
import { plural, t } from "@lingui/core/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/solid-query"
import { useNavigate } from "@tanstack/solid-router"
import { createEffect, createSignal, For, Match, on, Show, Switch } from "solid-js"

const running = (job: VaultImport | undefined) =>
  job !== undefined && (job.status === "queued" || job.status === "running")

/** One sentence per issue code; `subject` is the property, alias, tag, link or entry. */
const issueText = (code: ImportIssueCode, subject: string): string => {
  switch (code) {
    case "invalid_property":
      return t`Property “${subject}” has an invalid name or value and was left out.`
    case "empty_property":
      return t`Property “${subject}” is empty and was left out.`
    case "too_many_properties":
      return t`Property “${subject}” was left out: a doc keeps at most 50 properties.`
    case "invalid_alias":
      return t`Alias “${subject}” is not a valid title, repeats another or the title itself, and was left out.`
    case "too_many_aliases":
      return t`Alias “${subject}” was left out: a doc keeps at most 20 aliases.`
    case "invalid_tag":
      return t`Tag “${subject}” is not a valid tag and was left out.`
    case "unresolved_property_link":
      return t`Property link “${subject}” names nothing you can see and was kept as text.`
    case "unsafe_path":
      return t`“${subject}” has an unsafe path and was skipped.`
    case "skipped_entry":
      return t`“${subject}” is a hidden or system entry and was skipped.`
    case "unsupported_entry":
      return t`“${subject}” is a symlink, encrypted or unsupported entry and was skipped.`
    case "duplicate_path":
      return t`“${subject}” appears twice in the vault; only the first was imported.`
    case "note_too_large":
      return t`Note “${subject}” is larger than 1 MiB and was skipped.`
    case "attachment_too_large":
      return t`Attachment “${subject}” is too large and was skipped.`
    case "unresolved_link":
      return t`Link “${subject}” matches no note, heading, block or file.`
    case "ambiguous_link":
      return t`Link “${subject}” matches several notes with the same title.`
    case "missing_anchor":
      return t`Link “${subject}” points at a heading or block that does not exist.`
    case "missing_attachment":
      return t`Attachment “${subject}” could not be stored.`
  }
}

const phaseText = (phase: VaultImportPhase): string => {
  switch (phase) {
    case "queued":
      return t`Waiting to start`
    case "reading":
      return t`Reading the vault`
    case "attachments":
      return t`Storing attachments`
    case "notes":
      return t`Writing notes`
    case "done":
      return t`Finishing`
  }
}

const failureText = (failure: VaultImportFailure): string => {
  switch (failure) {
    case "not_a_zip":
      return t`The file is not a readable .zip archive.`
    case "too_many_notes":
      return t`The vault has more than ${VAULT_MAX_NOTES} notes.`
    case "too_many_entries":
      return t`The vault has more than ${VAULT_MAX_ENTRIES} files and folders.`
    case "too_large":
      return t`The vault is too large once unpacked.`
    case "too_deep":
      return t`The vault's folders are nested more than ${VAULT_MAX_DEPTH} levels deep.`
    case "unsafe_path":
      return t`The vault holds a path that leads outside it.`
    case "quota":
      return t`The workspace's storage is full.`
    case "forbidden":
      return t`You can no longer add docs there.`
    case "failed":
      return t`The import stopped on an unexpected error. Try again.`
  }
}

export interface VaultImportDialogProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  /** The project or the space to import into. */
  readonly parentId: EntityId
  readonly projectSlug: string | null
}

export const VaultImportDialog = (props: VaultImportDialogProps) => {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  let fileInput: HTMLInputElement | undefined
  const [file, setFile] = createSignal<File | null>(null)
  const [tooLarge, setTooLarge] = createSignal(false)
  const [started, setStarted] = createSignal<VaultImport | null>(null)

  const upload = useMutation(() => ({
    mutationFn: (chosen: File) => uploadVault(chosen, props.parentId),
    onSuccess: setStarted,
  }))
  const progress = useQuery(() => {
    const job = started()
    return {
      queryKey: ["vault-import", job?.id],
      queryFn: () => callApi((api) => api.docs.vaultImport({ params: { importId: job!.id } })),
      enabled: job !== null && running(job),
      refetchInterval: (query: { state: { data: VaultImport | undefined } }) =>
        running(query.state.data) ? 1000 : false,
    }
  })
  // Not read while pending: that would take the explorer under the dialog off the screen.
  const job = (): VaultImport | undefined =>
    (progress.isPending ? undefined : progress.data) ?? started() ?? undefined

  // The imported docs appear in the tree once the import is done.
  createEffect(
    on(
      () => job()?.status,
      (status) => {
        if (status === "done") void queryClient.invalidateQueries({ queryKey: ["docs"] })
      },
    ),
  )

  const close = () => {
    setFile(null)
    setTooLarge(false)
    setStarted(null)
    upload.reset()
    props.onOpenChange(false)
  }
  const start = () => {
    const chosen = file()
    if (chosen === null) return
    if (chosen.size > VAULT_MAX_ZIP_BYTES) {
      setTooLarge(true)
      return
    }
    upload.mutate(chosen)
  }

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) close()
      }}
      title={t`Import vault`}
      description={t`Imports an Obsidian vault exported as a .zip: its notes become docs, its folders stay folders, and its links and attachments are kept.`}
      footer={
        <Switch>
          <Match when={job() === undefined}>
            <Button variant="ghost" onClick={close}>
              {t`Cancel`}
            </Button>
            <Button
              variant="primary"
              disabled={file() === null || upload.isPending}
              onClick={start}
            >
              {upload.isPending ? t`Uploading…` : t`Import`}
            </Button>
          </Match>
          <Match when={job()?.status === "done" && job()?.rootFolderId != null}>
            <Button variant="ghost" onClick={close}>
              {t`Close`}
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                const folder = job()?.rootFolderId
                close()
                if (folder != null) void navigate({ href: folderHref(folder, props.projectSlug) })
              }}
            >
              {t`Open imported doc`}
            </Button>
          </Match>
          <Match when={true}>
            <Button onClick={close}>{running(job()) ? t`Continue in background` : t`Close`}</Button>
          </Match>
        </Switch>
      }
    >
      <Show
        when={job()}
        fallback={
          <div class="flex flex-col gap-2">
            <span id="vault-file-label" class="text-sm font-medium text-fg">
              {t`Vault .zip file`}
            </span>
            <div class="flex min-w-0 flex-wrap items-center gap-2">
              <Button
                aria-labelledby="vault-file-label vault-file-name"
                disabled={upload.isPending}
                onClick={() => fileInput?.click()}
              >
                {t`Choose .zip file`}
              </Button>
              <span
                id="vault-file-name"
                class="min-w-0 truncate text-sm text-fg-subtle"
                title={file()?.name}
              >
                {file()?.name ?? t`No file chosen`}
              </span>
              <input
                ref={(element) => {
                  fileInput = element
                }}
                type="file"
                accept=".zip,application/zip"
                tabIndex={-1}
                aria-hidden="true"
                class="sr-only"
                onChange={(event) => {
                  setFile(event.currentTarget.files?.[0] ?? null)
                  setTooLarge(false)
                  upload.reset()
                }}
              />
            </div>
            <Show when={tooLarge()}>
              <p role="alert" class="text-sm text-danger">
                {t`The .zip is larger than 1 GiB.`}
              </p>
            </Show>
            <Show when={upload.isError}>
              <p role="alert" class="text-sm text-danger">
                {errorKind(upload.error) === "validation"
                  ? t`The file is not a vault .zip, or it is too large.`
                  : t`The vault could not be uploaded. Check your connection and try again.`}
              </p>
            </Show>
          </div>
        }
      >
        {(current) => <ImportStatus job={current()} />}
      </Show>
      <Show when={progress.isError}>
        <p role="alert" class="mt-2 text-sm text-danger">
          {t`The import's progress could not be loaded. It goes on; check again later.`}
        </p>
      </Show>
    </Dialog>
  )
}

/** Progress while the import runs, its report once done, or why it failed. */
const ImportStatus = (props: { readonly job: VaultImport }) => {
  const name = () => props.job.name
  return (
    <Switch>
      <Match when={props.job.status === "failed"}>
        <div role="alert" class="flex flex-col gap-1 text-sm">
          <p class="font-medium text-danger">{t`Import of “${name()}” failed.`}</p>
          <p>{failureText(props.job.failure ?? "failed")}</p>
          <p class="text-fg-subtle">{t`Nothing was imported.`}</p>
        </div>
      </Match>
      <Match when={props.job.status === "done" && props.job.report}>
        {(report) => <ImportReport name={name()} report={report()} />}
      </Match>
      <Match when={true}>
        <div class="flex flex-col gap-2" aria-busy="true">
          <p class="text-sm font-medium">{t`Importing “${name()}”…`}</p>
          <progress
            class="h-1.5 w-full overflow-hidden rounded-full [&::-webkit-progress-bar]:bg-fill [&::-webkit-progress-value]:bg-accent"
            max={Math.max(props.job.total, 1)}
            value={props.job.done}
            aria-label={t`Import progress`}
          />
          <output aria-live="polite" class="block text-sm text-fg-subtle">
            {props.job.total > 0
              ? t`${phaseText(props.job.phase)}: ${props.job.done} of ${props.job.total}`
              : phaseText(props.job.phase)}
          </output>
        </div>
      </Match>
    </Switch>
  )
}

const ImportReport = (props: { readonly name: string; readonly report: VaultImportReport }) => {
  const counts = (): ReadonlyArray<readonly [string, number]> => [
    [t`Notes`, props.report.notes],
    [t`Folders`, props.report.folders],
    [t`Attachments`, props.report.attachments],
    [t`Resolved links`, props.report.resolvedLinks],
    [t`Unresolved links`, props.report.unresolvedLinks],
  ]
  const issues = (): ReadonlyArray<ImportIssue> => props.report.issues
  return (
    <div class="flex flex-col gap-3">
      <output class="block text-sm font-medium text-fg">{t`Imported “${props.name}”.`}</output>
      <dl class="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
        <For each={counts()}>
          {([label, value]) => (
            <div class="contents">
              <dt class="text-fg-subtle">{label}</dt>
              <dd class="text-end tabular-nums" aria-label={`${label}: ${value}`}>
                {value}
              </dd>
            </div>
          )}
        </For>
      </dl>
      <Show
        when={issues().length > 0 || props.report.moreIssues > 0}
        fallback={<p class="text-sm text-fg-subtle">{t`No issues.`}</p>}
      >
        <ul
          aria-label={t`Import issues`}
          class="flex max-h-60 flex-col gap-1 overflow-y-auto text-sm"
        >
          <For each={issues()}>
            {(issue) => (
              <li class="break-words">
                <Show when={issue.path !== ""}>
                  <span class="font-mono text-xs text-fg-subtle">{issue.path}</span>{" "}
                </Show>
                {issueText(issue.code, issue.subject)}
              </li>
            )}
          </For>
          <Show when={props.report.moreIssues > 0}>
            <li class="text-fg-subtle">
              {plural(props.report.moreIssues, {
                one: "# more issue not listed",
                other: "# more issues not listed",
              })}
            </li>
          </Show>
        </ul>
      </Show>
    </div>
  )
}
