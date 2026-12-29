import type {
  BundledComponent,
  ComponentConsent,
  InstalledComponent,
} from "@audit/domain/components/schema"
import type { ComponentContributions } from "@audit/domain/components/manifest"
import { Badge } from "@audit/kit/badge"
import { Banner } from "@audit/kit/banner"
import { Button, IconButton } from "@audit/kit/button"
import { Menu } from "@audit/kit/menu"
import Ellipsis from "lucide-solid/icons/ellipsis"
import { Switch } from "@audit/kit/choice"
import { ConfirmDialog, Dialog, TypedConfirmDialog } from "@audit/kit/dialog"
import { EmptyState } from "@audit/kit/empty"
import { FieldError } from "@audit/kit/field"
import { SettingsSection } from "@audit/kit/settings"
import { DataTable } from "@audit/kit/table"
import { adminComponentsQuery, holds, postFile } from "@audit/web-core/admin"
import { ApiError, callApi } from "@audit/web-core/api"
import { componentsKey, enabledComponentsQuery } from "@audit/web-core/extensions/enabled"
import { localized } from "@audit/web-core/extensions/text"
import { i18n } from "@audit/web-core/i18n"
import { sessionQuery } from "@audit/web-core/queries"
import { ReauthCancelled, withProof } from "@audit/web-core/reauth"
import { refusal } from "@audit/web-core/actions/run"
import { toast } from "@audit/web-core/toast"
import { t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import Puzzle from "lucide-solid/icons/puzzle"
import Upload from "lucide-solid/icons/upload"
import { createEffect, createSignal, For, Show } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { applyChange, Allowed, LoadFailed, SettingsScreen, usePending } from "../settings/frame.tsx"
import { ComponentEventsDialog } from "./component-events.tsx"
import { SchemaSettingsForm } from "./schema-form.tsx"

/** What a component adds to the app, grouped by kind: the kind in a word or two, then the names. */
type Contribution = { readonly kind: string; readonly names: ReadonlyArray<string> }

const contributionGroups = (
  contributes: ComponentContributions | undefined,
): ReadonlyArray<Contribution> => {
  if (contributes === undefined) return []
  const text = (value: Parameters<typeof localized>[0]) => localized(value, i18n.locale)
  const settings = contributes.settings
  const groups: ReadonlyArray<Contribution> = [
    { kind: t`Pages`, names: (contributes.navigation ?? []).map((entry) => text(entry.label)) },
    {
      kind: t`Search results`,
      names: contributes.search === undefined ? [] : [text(contributes.search.title)],
    },
    { kind: t`Items`, names: (contributes.itemTypes ?? []).map((entry) => text(entry.title)) },
    {
      kind: t`Notifications`,
      names: (contributes.notifications ?? []).map((entry) => text(entry.title)),
    },
    {
      kind: t`Slash commands`,
      names: (contributes.slashCommands ?? []).map((entry) => text(entry.title)),
    },
    { kind: t`Doc blocks`, names: (contributes.docBlocks ?? []).map((entry) => text(entry.title)) },
    {
      kind: t`Permissions`,
      names: (contributes.permissions ?? []).map((entry) => text(entry.title)),
    },
    {
      kind: t`Settings`,
      names: [
        ...(settings?.workspace === undefined ? [] : [t`Workspace`]),
        ...(settings?.user === undefined ? [] : [t`Personal`]),
        ...(settings?.project === undefined ? [] : [t`Project`]),
      ],
    },
  ]
  return groups.filter((group) => group.names.length > 0)
}

/** One chip per kind: "Pages: Calendar", "Notifications: 4" with the names on hover and read out. */
const ContributionChips = (props: { groups: ReadonlyArray<Contribution> }) => (
  <ul aria-label={t`What it adds`} class="flex flex-wrap gap-1.5">
    <For each={props.groups}>
      {(group) => (
        <li>
          <Badge title={group.names.join(", ")}>
            {group.names.length === 1
              ? `${group.kind}: ${group.names[0]}`
              : `${group.kind}: ${group.names.length}`}
            <Show when={group.names.length > 1}>
              <span class="sr-only"> ({group.names.join(", ")})</span>
            </Show>
          </Badge>
        </li>
      )}
    </For>
  </ul>
)

const statusText = (component: InstalledComponent) => {
  switch (component.status) {
    case "enabled":
      return t`Running`
    case "disabled":
      return t`Turned off`
    case "failed":
      return t`Failed`
    case "blocked":
      return t`Blocked`
    case "uninstalled":
      return t`Uninstalled`
  }
}

const statusTone = (component: InstalledComponent) =>
  component.status === "enabled"
    ? ("success" as const)
    : component.status === "failed" || component.status === "blocked"
      ? ("danger" as const)
      : ("neutral" as const)

/** A package to inspect and install: one the server came with, or a file the owner uploads. */
type Candidate =
  | { readonly kind: "bundled"; readonly file: string }
  | { readonly kind: "upload"; readonly file: File }

/**
 * The component store, the owner's: the installed components with their state, the packages the
 * server came with, and installing from a file. Each says what it does, what it may do and what it
 * adds. Components are trusted code; the page says so before anything is installed.
 */
export const StorePage = () => {
  const queryClient = useQueryClient()
  const session = useQuery(() => sessionQuery)
  const list = useQuery(() => adminComponentsQuery)
  const enabled = useQuery(() => enabledComponentsQuery)
  const [candidate, setCandidate] = createSignal<Candidate | null>(null)
  const [uninstalling, setUninstalling] = createSignal<InstalledComponent | null>(null)
  const [purging, setPurging] = createSignal<InstalledComponent | null>(null)
  const [settingsOf, setSettingsOf] = createSignal<InstalledComponent | null>(null)
  const [eventsOf, setEventsOf] = createSignal<InstalledComponent | null>(null)
  const [inspecting, inspectRun] = usePending()
  const [consent, setConsent] = createSignal<ComponentConsent | null>(null)
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: adminComponentsQuery.queryKey }),
      queryClient.invalidateQueries({ queryKey: componentsKey }),
    ])
  const text = (value: Parameters<typeof localized>[0]) => localized(value, i18n.locale)
  const installedVersion = (id: string | null) =>
    list.data?.installed.find((entry) => entry.id === id && entry.status !== "uninstalled")?.version
  const contributesOf = (id: string) => enabled.data?.find((entry) => entry.id === id)?.contributes

  const inspect = (next: Candidate) =>
    void inspectRun(async () => {
      try {
        setConsent(
          next.kind === "bundled"
            ? await callApi((api) =>
                api.componentsAdmin.inspect({ payload: { file: next.file as never } }),
              )
            : await postFile<ComponentConsent>("/api/admin/components/upload/inspect", next.file),
        )
        setCandidate(next)
      } catch (error) {
        toast({ title: refusal(error), tone: "error" })
      }
    })

  const toggle = (component: InstalledComponent, on: boolean) =>
    void applyChange(
      () =>
        withProof("components.manage", (headers) =>
          callApi(
            (api) =>
              on
                ? api.componentsAdmin.enable({ params: { id: component.id } })
                : api.componentsAdmin.disable({ params: { id: component.id } }),
            undefined,
            headers,
          ),
        ).then(refresh),
      on ? t`${component.name} turned on` : t`${component.name} turned off`,
    )

  // Rows keep their identity across refreshes, so the switch that asked keeps focus once a
  // change is confirmed.
  const [active, setActive] = createStore<Array<InstalledComponent>>([])
  createEffect(() =>
    setActive(
      reconcile(
        (list.data?.installed ?? []).filter((entry) => entry.status !== "uninstalled"),
        { key: "id" },
      ),
    ),
  )

  return (
    <Allowed when={holds(session.data ?? undefined, "components.manage")} title={t`Components`}>
      <SettingsScreen
        title={t`Components`}
        description={t`Add features to the workspace: what each does, what it may do and what it adds.`}
        wide
        actions={
          <Show when={list.data?.uploads === true}>
            <label class="inline-flex">
              <input
                type="file"
                accept=".zip,application/zip"
                class="sr-only"
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0]
                  event.currentTarget.value = ""
                  if (file !== undefined) inspect({ kind: "upload", file })
                }}
              />
              <Button
                icon={Upload}
                collapse
                loading={inspecting()}
                onClick={(event) =>
                  (event.currentTarget.previousElementSibling as HTMLInputElement).click()
                }
              >
                {t`Install from a file`}
              </Button>
            </label>
          </Show>
        }
      >
        <section aria-label={t`A component runs with the server's full access`}>
          <Banner tone="warning" title={t`A component runs with the server's full access`}>
            {t`Install only components you trust, as you would any program on the server. The permissions they list inform you; they do not restrict what the code can do.`}
          </Banner>
        </section>
        <Show when={list.data?.safeMode === true}>
          <Banner tone="info" title={t`Safe mode`}>
            {t`The server started with components off. Nothing here runs until it restarts normally.`}
          </Banner>
        </Show>
        <Show when={!list.isError} fallback={<LoadFailed onRetry={() => void list.refetch()} />}>
          <SettingsSection
            title={t`Installed`}
            description={t`Turning one off hides everything it adds; its data stays until you purge it.`}
          >
            <DataTable
              label={t`Installed components`}
              rows={list.isPending ? undefined : active}
              rowId={(component) => component.id}
              rowLabel={(component) => component.name}
              phone="stack"
              empty={
                <EmptyState
                  size="sm"
                  icon={Puzzle}
                  title={t`No components installed`}
                  description={t`Install one the server came with below.`}
                />
              }
              columns={[
                {
                  id: "component",
                  header: t`Component`,
                  cell: (component) => (
                    <div class="flex min-w-0 flex-col gap-1">
                      <span class="font-medium text-fg-strong">{component.name}</span>
                      <span class="text-sm text-fg-subtle">{text(component.description)}</span>
                      <Show when={component.lastError}>
                        <span class="text-sm text-danger">{t`Last error: ${component.lastError ?? ""}`}</span>
                      </Show>
                      <Show when={component.permissions.length > 0}>
                        <span class="text-sm text-fg-subtle">
                          {component.permissions.map((entry) => text(entry.title)).join(" · ")}
                        </span>
                      </Show>
                      <Show when={contributionGroups(contributesOf(component.id)).length > 0}>
                        <ContributionChips
                          groups={contributionGroups(contributesOf(component.id))}
                        />
                      </Show>
                    </div>
                  ),
                },
                {
                  id: "version",
                  header: t`Version`,
                  width: "w-24",
                  phone: "labelled",
                  cell: (component) => <span class="tabular-nums">{component.version}</span>,
                },
                {
                  id: "status",
                  header: t`Status`,
                  width: "w-28",
                  phone: "labelled",
                  cell: (component) => (
                    <Badge tone={statusTone(component)} dot>
                      {statusText(component)}
                    </Badge>
                  ),
                },
                {
                  id: "actions",
                  header: t`Actions`,
                  width: "w-28",
                  cell: (component) => (
                    <span class="flex items-center gap-1">
                      <Switch
                        label={component.name}
                        hideLabel
                        class="min-h-11 sm:min-h-0"
                        checked={component.status === "enabled"}
                        onChange={(on) => toggle(component, on)}
                      />
                      <Menu
                        placement="bottom-end"
                        entries={[
                          // Only for one with a workspace form; one person's or one project's are
                          // in their own settings pages.
                          ...(contributesOf(component.id)?.settings?.workspace === undefined
                            ? []
                            : [{ label: t`Settings`, onSelect: () => setSettingsOf(component) }]),
                          { label: t`Events`, onSelect: () => setEventsOf(component) },
                          { type: "separator" as const },
                          {
                            label: t`Uninstall`,
                            danger: true,
                            onSelect: () => setUninstalling(component),
                          },
                          {
                            label: t`Purge data`,
                            danger: true,
                            onSelect: () => setPurging(component),
                          },
                        ]}
                        trigger={(trigger) => (
                          <IconButton
                            {...trigger}
                            icon={Ellipsis}
                            label={t`More actions for ${component.name}`}
                          />
                        )}
                      />
                    </span>
                  ),
                },
              ]}
            />
          </SettingsSection>
          <SettingsSection
            title={t`Come with the server`}
            description={t`Official and bundled components, ready to install.`}
          >
            <ul
              class="flex flex-col divide-y divide-hairline"
              aria-label={t`Components that come with the server`}
            >
              <For
                each={list.data?.available ?? []}
                fallback={
                  <li class="px-4 py-3 text-sm text-fg-subtle">{t`None came with this server.`}</li>
                }
              >
                {(bundle) => (
                  <BundleRow
                    bundle={bundle}
                    installed={installedVersion(bundle.id)}
                    onInstall={() => inspect({ kind: "bundled", file: bundle.file })}
                    busy={inspecting()}
                  />
                )}
              </For>
            </ul>
          </SettingsSection>
        </Show>
        <InstallDialog
          candidate={candidate()}
          consent={consent()}
          onClose={() => {
            setCandidate(null)
            setConsent(null)
          }}
          onInstalled={refresh}
        />
        <Dialog
          open={settingsOf() !== null}
          onOpenChange={(open) => {
            if (!open) setSettingsOf(null)
          }}
          title={t`Settings of ${settingsOf()?.name ?? ""}`}
          size="lg"
          footer={<Button onClick={() => setSettingsOf(null)}>{t`Done`}</Button>}
        >
          <Show when={settingsOf()} keyed>
            {(component) => (
              <div class="flex flex-col gap-4">
                <SchemaSettingsForm
                  componentId={component.id}
                  scope="workspace"
                  title={t`Workspace`}
                />
                <p class="text-sm text-fg-subtle">
                  {t`Settings for one person or one project are in their own settings pages.`}
                </p>
              </div>
            )}
          </Show>
        </Dialog>
        <ComponentEventsDialog component={eventsOf()} onClose={() => setEventsOf(null)} />
        <ConfirmDialog
          open={uninstalling() !== null}
          onOpenChange={(open) => {
            if (!open) setUninstalling(null)
          }}
          title={t`Uninstall ${uninstalling()?.name ?? ""}?`}
          description={t`It stops and everything it adds disappears. Its data stays on the server, so installing it again brings it back; purge to delete it.`}
          confirmLabel={t`Uninstall`}
          danger
          onConfirm={async () => {
            const component = uninstalling()
            if (component !== null)
              await applyChange(
                () =>
                  withProof("components.manage", (headers) =>
                    callApi(
                      (api) => api.componentsAdmin.uninstall({ params: { id: component.id } }),
                      undefined,
                      headers,
                    ),
                  ).then(refresh),
                t`${component.name} uninstalled`,
              )
            setUninstalling(null)
          }}
        />
        <TypedConfirmDialog
          open={purging() !== null}
          onOpenChange={(open) => {
            if (!open) setPurging(null)
          }}
          title={t`Purge ${purging()?.name ?? ""}?`}
          description={t`Deletes the component and all its data for good: its tables, its stored settings and secrets, its items, notifications, roles and permissions. This cannot be undone. Type its id to confirm.`}
          name={purging()?.id ?? ""}
          confirmLabel={t`Purge`}
          onConfirm={async () => {
            const component = purging()
            if (component !== null)
              await applyChange(
                () =>
                  withProof("components.manage", (headers) =>
                    callApi(
                      (api) =>
                        api.componentsAdmin.purge({
                          params: { id: component.id },
                          payload: { confirm: component.id },
                        }),
                      undefined,
                      headers,
                    ),
                  ).then(refresh),
                t`${component.name} purged`,
              )
            setPurging(null)
          }}
        />
      </SettingsScreen>
    </Allowed>
  )
}

const BundleRow = (props: {
  bundle: BundledComponent
  installed: string | undefined
  busy: boolean
  onInstall: () => void
}) => {
  const text = (value: Parameters<typeof localized>[0]) => localized(value, i18n.locale)
  const name = () => props.bundle.name ?? props.bundle.file
  return (
    <li class="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-start sm:gap-6">
      <div class="min-w-0 flex-1">
        <h3 class="text-base font-medium text-fg-strong">{name()}</h3>
        <Show when={props.bundle.description}>
          {(description) => <p class="text-sm text-fg-subtle">{text(description())}</p>}
        </Show>
        <Show when={props.bundle.permissions.length > 0}>
          <ul class="mt-1 flex flex-wrap gap-1.5" aria-label={t`What it may do`}>
            <For each={props.bundle.permissions}>
              {(entry) => (
                <li>
                  <Badge>{text(entry.title)}</Badge>
                </li>
              )}
            </For>
          </ul>
        </Show>
        <Show when={props.bundle.problem}>
          <p class="mt-1 text-sm text-danger">{props.bundle.problem}</p>
        </Show>
      </div>
      <div class="flex items-center gap-2">
        <Show when={props.bundle.version}>
          <span class="text-sm text-fg-subtle tabular-nums">{props.bundle.version}</span>
        </Show>
        <Show
          when={props.installed === undefined}
          fallback={
            <Show
              when={props.installed !== props.bundle.version}
              fallback={<Badge tone="success">{t`Installed`}</Badge>}
            >
              <Button size="sm" disabled={props.busy} onClick={() => props.onInstall()}>
                {t`Update`}
              </Button>
            </Show>
          }
        >
          <Button
            size="sm"
            variant="primary"
            disabled={props.bundle.problem !== null || props.busy}
            onClick={() => props.onInstall()}
          >
            {t`Install`}
          </Button>
        </Show>
      </div>
    </li>
  )
}

/**
 * Install or update, second step: what the package is, what it may do (new permissions marked on
 * an update), what it adds, then confirming identity. A package that installs but does not start
 * says why here.
 */
const InstallDialog = (props: {
  candidate: Candidate | null
  consent: ComponentConsent | null
  onClose: () => void
  onInstalled: () => Promise<unknown>
}) => {
  const [failed, setFailed] = createSignal<string>()
  const [pending, run] = usePending()
  const text = (value: Parameters<typeof localized>[0]) => localized(value, i18n.locale)
  const manifest = () => props.consent?.manifest

  const install = () => {
    const consent = props.consent
    const candidate = props.candidate
    if (consent === null || candidate === null) return
    const permissions = consent.permissions.map((entry) => entry.permission)
    void run(async () => {
      setFailed(undefined)
      try {
        const installed = await withProof("components.manage", (headers) =>
          candidate.kind === "bundled"
            ? callApi(
                (api) =>
                  api.componentsAdmin.install({
                    payload: { file: candidate.file as never, sha256: consent.sha256, permissions },
                  }),
                undefined,
                headers,
              )
            : postFile<InstalledComponent>(
                "/api/admin/components/upload",
                candidate.file,
                { sha256: consent.sha256, permissions: permissions.join(",") },
                headers,
              ),
        )
        await props.onInstalled()
        if (installed.status === "failed" || installed.status === "blocked") {
          setFailed(installed.lastError ?? t`It installed but did not start.`)
          return
        }
        props.onClose()
      } catch (error) {
        if (error instanceof ReauthCancelled) return
        // A package that installs but fails to start is refused with why; the list shows it failed.
        const why = startFailure(error)
        if (why === null) toast({ title: refusal(error), tone: "error" })
        else {
          setFailed(why)
          await props.onInstalled()
        }
      }
    })
  }

  return (
    <Dialog
      open={props.consent !== null}
      onOpenChange={(open) => {
        if (!open) {
          setFailed(undefined)
          props.onClose()
        }
      }}
      title={
        props.consent?.installed === null
          ? t`Install ${manifest()?.name ?? ""} ${manifest()?.version ?? ""}`
          : t`Update ${manifest()?.name ?? ""} to ${manifest()?.version ?? ""}`
      }
      description={manifest() === undefined ? undefined : text(manifest()!.description)}
      size="lg"
      footer={
        <>
          <Button onClick={props.onClose}>{t`Cancel`}</Button>
          <Show when={failed() === undefined}>
            <Button variant="primary" loading={pending()} onClick={install}>
              {props.consent?.installed === null ? t`Install` : t`Update`}
            </Button>
          </Show>
        </>
      }
    >
      <Show when={props.consent}>
        {(consent) => (
          <div class="flex flex-col gap-4">
            <p class="text-base text-fg">{text(consent().enforcement)}</p>
            <section class="flex flex-col gap-2">
              <h3 class="text-base font-medium text-fg">{t`What it may do`}</h3>
              <ul class="flex flex-col gap-2">
                <For
                  each={consent().permissions}
                  fallback={
                    <li class="text-sm text-fg-subtle">{t`Nothing beyond its own data.`}</li>
                  }
                >
                  {(entry) => (
                    <li>
                      <span class="flex items-center gap-2 text-base text-fg">
                        {text(entry.title)}
                        <Show when={consent().added.includes(entry.permission)}>
                          <Badge tone="warning">{t`New`}</Badge>
                        </Show>
                      </span>
                      <span class="text-sm text-fg-subtle">{text(entry.description)}</span>
                    </li>
                  )}
                </For>
              </ul>
            </section>
            <Show when={contributionGroups(consent().manifest.contributes).length > 0}>
              <section class="flex flex-col gap-2">
                <h3 class="text-base font-medium text-fg">{t`What it adds`}</h3>
                <dl class="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 text-sm">
                  <For each={contributionGroups(consent().manifest.contributes)}>
                    {(group) => (
                      <>
                        <dt class="text-fg-subtle">{group.kind}</dt>
                        <dd class="text-fg">{group.names.join(", ")}</dd>
                      </>
                    )}
                  </For>
                </dl>
              </section>
            </Show>
            <p class="text-sm text-fg-subtle">
              {t`Package hash`} <code class="font-mono break-all">{consent().sha256}</code>
            </p>
            <Show when={failed()}>
              <FieldError>{failed()}</FieldError>
            </Show>
          </div>
        )}
      </Show>
    </Dialog>
  )
}

/** The server's words when an installed package did not start; null for any other refusal. */
const startFailure = (error: unknown): string | null => {
  if (!(error instanceof ApiError) || error._tag === "Forbidden") return null
  const detail = error.detail
  return typeof detail === "object" &&
    detail !== null &&
    "message" in detail &&
    typeof detail.message === "string"
    ? detail.message
    : null
}
