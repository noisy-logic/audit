/**
 * `/admin/components`: the owner installs, updates, turns on and off, uninstalls and purges
 * components. Installing, updating and turning one on need the owner's password (or code) again,
 * and the page says before each of them that a component runs with the server's full access.
 */
import { Trans, useLingui } from "@lingui/react/macro"
import type { ComponentPermission } from "@audit/domain/components/manifest"
import { componentSchemaName, type ComponentId } from "@audit/domain/components/manifest"
import type {
  BundledComponent,
  ComponentAdminList,
  InstalledComponent,
} from "@audit/domain/components/schema"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@audit/ui/alert-dialog.tsx"
import { Badge } from "@audit/ui/badge.tsx"
import { Button } from "@audit/ui/button.tsx"
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@audit/ui/menu.tsx"
import {
  Table,
  TableActionsCell,
  TableActionsHead,
  TableBody,
  TableCard,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@audit/ui/table.tsx"
import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  MoreHorizontal,
  Package,
  ServerCog,
  ShieldAlert,
  TriangleAlert,
  Upload,
} from "lucide-react"
import { useRef, useState, type ReactNode } from "react"
import { toast } from "sonner"
import { ApiError, callApi } from "../../../lib/api.ts"
import { adminComponentsKey, componentsKey } from "../../../lib/extensions/enabled.ts"
import { localized } from "../../../lib/extensions/text.ts"
import { sessionQuery } from "../../../lib/queries.ts"
import { EmptyState, ErrorMessage, LoadingRows, PageHeader } from "../../feedback.tsx"
import { TextField } from "../../form.tsx"
import { ConfirmOwnerDialog, type OwnerProof } from "./confirm-owner.tsx"
import { PermissionList } from "./permissions.tsx"
import { problemOf } from "./problems.ts"

const adminComponentsQuery = queryOptions({
  queryKey: adminComponentsKey,
  queryFn: () => callApi((api) => api.componentsAdmin.list()),
})

/** Largest upload the server takes. */
const MAX_UPLOAD_MB = 25

/** What the owner is about to confirm with their password. */
type Pending =
  | { readonly kind: "install"; readonly bundle: BundledComponent; readonly update: boolean }
  | { readonly kind: "upload"; readonly file: File }
  | { readonly kind: "enable"; readonly component: InstalledComponent }

/** Posts an uploaded package; errors come back as the API's (`_tag`, `message`). */
const uploadPackage = async (file: File, proof: OwnerProof): Promise<InstalledComponent> => {
  const form = new FormData()
  form.set("file", file)
  if (proof.password !== undefined) form.set("password", proof.password)
  if (proof.totpCode !== undefined) form.set("totpCode", proof.totpCode)
  const response = await fetch("/api/admin/components/upload", {
    method: "POST",
    body: form,
    credentials: "same-origin",
  })
  const body: unknown = await response.json().catch(() => null)
  if (response.ok) return body as InstalledComponent
  const tag =
    typeof body === "object" && body !== null && "_tag" in body && typeof body._tag === "string"
      ? body._tag
      : "UnknownError"
  throw new ApiError(tag, body)
}

function Notice({
  icon: Icon,
  tone = "default",
  title,
  children,
}: {
  readonly icon: typeof ShieldAlert
  readonly tone?: "default" | "danger"
  readonly title: string
  readonly children: ReactNode
}) {
  return (
    <section
      aria-label={title}
      className={`flex gap-3 rounded-lg border bg-surface p-4 ${tone === "danger" ? "border-danger/40" : "border-hairline"}`}
    >
      <Icon
        aria-hidden="true"
        className={`mt-0.5 size-5 shrink-0 ${tone === "danger" ? "text-danger" : "text-fg-muted"}`}
      />
      <div className="min-w-0 space-y-1 text-base">
        <h2 className="font-semibold text-fg-strong">{title}</h2>
        {children}
      </div>
    </section>
  )
}

/** Said wherever the owner decides to run a component. */
function TrustWarning() {
  const { t } = useLingui()
  return (
    <Notice
      icon={ShieldAlert}
      tone="danger"
      title={t`A component runs with the server's full access`}
    >
      <p className="text-fg-muted">
        <Trans>
          It can read and change every project, doc, chat and account, read the server's secrets and
          contact any host. It is only as trustworthy as its author: install only what you would
          trust as much as the server itself. The permissions it lists are what its author says it
          does; they inform you and do not restrict it.
        </Trans>
      </p>
    </Notice>
  )
}

function StatusBadge({ component }: { readonly component: InstalledComponent }) {
  const { t } = useLingui()
  switch (component.status) {
    case "enabled":
      return component.active ? (
        // The same tinted scale as the other statuses; the dot tells it apart.
        <Badge variant="secondary">
          <span aria-hidden="true" className="size-1.5 rounded-full bg-success" />
          {t`Running`}
        </Badge>
      ) : (
        <Badge variant="outline">{t`On, not running here`}</Badge>
      )
    case "failed":
      return <Badge variant="destructive">{t`Failed`}</Badge>
    case "disabled":
      return <Badge variant="secondary">{t`Turned off`}</Badge>
    case "uninstalled":
      return <Badge variant="outline">{t`Uninstalled, data kept`}</Badge>
  }
}

function InstalledTable({
  installed,
  available,
  onUpdate,
  onEnable,
  onDisable,
  onUninstall,
  onPurge,
}: {
  readonly installed: ReadonlyArray<InstalledComponent>
  readonly available: ReadonlyArray<BundledComponent>
  readonly onUpdate: (bundle: BundledComponent) => void
  readonly onEnable: (component: InstalledComponent) => void
  readonly onDisable: (component: InstalledComponent) => void
  readonly onUninstall: (component: InstalledComponent) => void
  readonly onPurge: (component: InstalledComponent) => void
}) {
  const { t, i18n } = useLingui()
  const dateFormat = new Intl.DateTimeFormat(i18n.locale, { dateStyle: "medium" })
  if (installed.length === 0) {
    return (
      <EmptyState
        icon={Package}
        title={t`No components installed`}
        description={t`Install one of the packages below.`}
      />
    )
  }
  return (
    <TableCard>
      <Table stacked aria-label={t`Installed components`}>
        <TableHeader>
          <TableRow>
            <TableHead>{t`Component`}</TableHead>
            <TableHead>{t`Version`}</TableHead>
            <TableHead>{t`Status`}</TableHead>
            <TableHead className="hidden lg:table-cell">{t`Permissions`}</TableHead>
            <TableActionsHead label={t`Actions`} />
          </TableRow>
        </TableHeader>
        <TableBody>
          {installed.map((component) => {
            const update = available.find(
              (bundle) =>
                bundle.id === component.id &&
                bundle.problem === null &&
                bundle.version !== component.version &&
                component.status !== "uninstalled",
            )
            return (
              <TableRow key={component.id} data-component={component.id}>
                <TableCell label={t`Component`} className="whitespace-normal">
                  <div className="font-medium text-fg-strong">{component.name}</div>
                  <div className="text-sm text-fg-muted">
                    {localized(component.description, i18n.locale)}
                  </div>
                  <div className="text-xs text-fg-muted">
                    {component.id} · {component.source === "bundled" ? t`Bundled` : t`Uploaded`} ·{" "}
                    {t`Changed ${dateFormat.format(component.updatedAt)}`}
                  </div>
                  {component.lastError !== null && (
                    <p className="mt-1 text-sm break-words text-danger">
                      {t`Last error: ${component.lastError}`}
                    </p>
                  )}
                  {/* Below 1024 px a column of its own would squeeze the description. */}
                  <div className="mt-2 lg:hidden">
                    <PermissionList permissions={component.permissions} />
                  </div>
                </TableCell>
                <TableCell label={t`Version`}>
                  {component.version}
                  {update !== undefined && (
                    <div className="text-xs text-fg-muted">{t`${update.version ?? ""} available`}</div>
                  )}
                </TableCell>
                <TableCell label={t`Status`}>
                  <StatusBadge component={component} />
                </TableCell>
                <TableCell
                  label={t`Permissions`}
                  className="hidden whitespace-normal lg:table-cell"
                >
                  <PermissionList permissions={component.permissions} />
                </TableCell>
                <TableActionsCell>
                  <Menu>
                    <MenuTrigger
                      render={
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={t`Actions for ${component.name}`}
                        />
                      }
                    >
                      <MoreHorizontal aria-hidden="true" />
                    </MenuTrigger>
                    <MenuContent align="end">
                      {update !== undefined && (
                        <MenuItem onClick={() => onUpdate(update)}>
                          {t`Update to ${update.version ?? ""}`}
                        </MenuItem>
                      )}
                      {(component.status === "disabled" || component.status === "failed") && (
                        <MenuItem onClick={() => onEnable(component)}>{t`Turn on`}</MenuItem>
                      )}
                      {(component.status === "enabled" || component.status === "failed") && (
                        <MenuItem onClick={() => onDisable(component)}>{t`Turn off`}</MenuItem>
                      )}
                      {component.status !== "uninstalled" ? (
                        <MenuItem variant="destructive" onClick={() => onUninstall(component)}>
                          {t`Uninstall`}
                        </MenuItem>
                      ) : (
                        <MenuItem variant="destructive" onClick={() => onPurge(component)}>
                          {t`Purge its data`}
                        </MenuItem>
                      )}
                    </MenuContent>
                  </Menu>
                </TableActionsCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </TableCard>
  )
}

function AvailableList({
  available,
  installed,
  onInstall,
}: {
  readonly available: ReadonlyArray<BundledComponent>
  readonly installed: ReadonlyArray<InstalledComponent>
  readonly onInstall: (bundle: BundledComponent, update: boolean) => void
}) {
  const { t, i18n } = useLingui()
  if (available.length === 0) {
    return (
      <EmptyState
        size="sm"
        icon={Package}
        title={t`The server's components folder (COMPONENTS_DIR) holds no packages.`}
      />
    )
  }
  return (
    <ul className="grid gap-3 md:grid-cols-2">
      {available.map((bundle) => {
        const current = installed.find((component) => component.id === bundle.id)
        const live = current !== undefined && current.status !== "uninstalled"
        const same = live && current.version === bundle.version
        return (
          <li
            key={bundle.file}
            data-bundle={bundle.file}
            className="flex flex-col gap-2 rounded-lg border border-hairline bg-surface p-4"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="font-semibold text-fg-strong">{bundle.name ?? bundle.file}</h3>
              <span className="text-sm text-fg-muted">{bundle.version}</span>
            </div>
            {bundle.description !== null && (
              <p className="text-sm text-fg-muted">{localized(bundle.description, i18n.locale)}</p>
            )}
            {bundle.problem !== null ? (
              <p className="text-sm text-danger">{t`Cannot be installed: ${bundle.problem}`}</p>
            ) : (
              <>
                <PermissionList permissions={bundle.permissions} />
                <div className="mt-auto pt-1">
                  {same ? (
                    <Badge variant="secondary">{t`Installed`}</Badge>
                  ) : (
                    <Button size="sm" onClick={() => onInstall(bundle, live)}>
                      {live ? t`Update to ${bundle.version ?? ""}` : t`Install`}
                    </Button>
                  )}
                </div>
              </>
            )}
          </li>
        )
      })}
    </ul>
  )
}

function PurgeDialog({
  component,
  onOpenChange,
  onDone,
}: {
  readonly component: InstalledComponent | null
  readonly onOpenChange: (open: boolean) => void
  readonly onDone: () => void
}) {
  const { t } = useLingui()
  const [typed, setTyped] = useState("")
  const purge = useMutation({
    mutationFn: (id: ComponentId) =>
      callApi((api) =>
        api.componentsAdmin.purge({ params: { id }, payload: { confirm: typed.trim() } }),
      ),
    onSuccess: () => {
      setTyped("")
      onDone()
    },
  })
  const problem = purge.error === null ? null : problemOf(purge.error)
  const id = component?.id ?? ""
  const schema = component === null ? "" : componentSchemaName(component.id)
  return (
    <AlertDialog
      open={component !== null}
      onOpenChange={(open) => {
        if (!open) {
          setTyped("")
          purge.reset()
        }
        onOpenChange(open)
      }}
    >
      <AlertDialogContent>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            if (component !== null) purge.mutate(component.id)
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{t`Purge the data of ${component?.name ?? ""}?`}</AlertDialogTitle>
            <AlertDialogDescription>
              <Trans>
                This deletes for good, and no backup taken later has it: the database schema{" "}
                <code>{schema}</code> with every table and row in it, the record of its migrations,
                and the secrets it stored (passwords and tokens). It also leaves this list. Entries
                in the audit log stay.
              </Trans>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <TextField
            name="component-purge-confirm"
            label={t`Type ${id} to confirm`}
            autoComplete="off"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            error={problem?.field === "confirm" ? problem.message : undefined}
          />
          {problem !== null && problem.field !== "confirm" && (
            <p role="alert" className="text-sm text-danger">
              {problem.message}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>{t`Cancel`}</AlertDialogCancel>
            <Button
              type="submit"
              variant="destructive-solid"
              disabled={typed.trim() !== id || purge.isPending}
            >
              {t`Purge`}
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function UninstallDialog({
  component,
  onOpenChange,
  onConfirm,
  pending,
}: {
  readonly component: InstalledComponent | null
  readonly onOpenChange: (open: boolean) => void
  readonly onConfirm: (component: InstalledComponent) => void
  readonly pending: boolean
}) {
  const { t } = useLingui()
  const schema = component === null ? "" : componentSchemaName(component.id)
  return (
    <AlertDialog open={component !== null} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t`Uninstall ${component?.name ?? ""}?`}</AlertDialogTitle>
          <AlertDialogDescription>
            <Trans>
              Its code is removed and its waiting background jobs are dropped. Its data (the
              database schema <code>{schema}</code> and its secrets) stays, in case you install it
              again; purge it afterwards to delete it.
            </Trans>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t`Cancel`}</AlertDialogCancel>
          <Button
            variant="destructive-solid"
            disabled={pending}
            onClick={() => component !== null && onConfirm(component)}
          >
            {t`Uninstall`}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function Section({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section aria-label={title} className="space-y-3">
      <h2 className="text-lg font-semibold text-fg-strong">{title}</h2>
      {children}
    </section>
  )
}

function ManageComponents({ data }: { readonly data: ComponentAdminList }) {
  const { t, i18n } = useLingui()
  const queryClient = useQueryClient()
  const fileInput = useRef<HTMLInputElement>(null)
  const [pending, setPending] = useState<Pending | null>(null)
  const [uninstalling, setUninstalling] = useState<InstalledComponent | null>(null)
  const [purging, setPurging] = useState<InstalledComponent | null>(null)

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: adminComponentsKey })
    void queryClient.invalidateQueries({ queryKey: componentsKey })
  }

  const confirm = useMutation({
    mutationFn: ({ target, proof }: { target: Pending; proof: OwnerProof }) => {
      switch (target.kind) {
        case "install":
          return callApi((api) =>
            api.componentsAdmin.install({ payload: { file: target.bundle.file, ...proof } }),
          )
        case "upload":
          return uploadPackage(target.file, proof)
        case "enable":
          return callApi((api) =>
            api.componentsAdmin.enable({ params: { id: target.component.id }, payload: proof }),
          )
      }
    },
    // A package that installed but did not start is in the list as failed: show it either way.
    onSettled: () => refresh(),
    onSuccess: (component) => {
      setPending(null)
      if (component.status === "enabled") toast.success(t`${component.name} is running`)
      else toast.error(t`${component.name} did not start: ${component.lastError ?? ""}`)
    },
  })

  const disable = useMutation({
    mutationFn: (id: ComponentId) =>
      callApi((api) => api.componentsAdmin.disable({ params: { id } })),
    onSuccess: (component) => {
      refresh()
      toast.success(t`${component.name} is turned off`)
    },
    onError: () => toast.error(t`It could not be turned off. Try again.`),
  })

  const uninstall = useMutation({
    mutationFn: (id: ComponentId) =>
      callApi((api) => api.componentsAdmin.uninstall({ params: { id } })),
    onSuccess: (component) => {
      setUninstalling(null)
      refresh()
      toast.success(t`${component.name} is uninstalled; its data is kept`)
    },
    onError: () => toast.error(t`It could not be uninstalled. Try again.`),
  })

  const open = (next: Pending) => {
    confirm.reset()
    setPending(next)
  }

  const dialog = (() => {
    if (pending === null) return null
    switch (pending.kind) {
      case "install": {
        const { bundle, update } = pending
        const name = bundle.name ?? bundle.file
        return {
          title: update
            ? t`Update ${name} to ${bundle.version ?? ""}`
            : t`Install ${name} ${bundle.version ?? ""}`,
          description:
            bundle.description === null ? undefined : localized(bundle.description, i18n.locale),
          permissions: bundle.permissions,
          label: update ? t`Update` : t`Install`,
        }
      }
      case "upload":
        return {
          title: t`Install ${pending.file.name}`,
          description: t`An uploaded package. The server checks it before installing it.`,
          permissions: null,
          label: t`Install`,
        }
      case "enable":
        return {
          title: t`Turn on ${pending.component.name}`,
          description: localized(pending.component.description, i18n.locale),
          permissions: pending.component.permissions,
          label: t`Turn on`,
        }
    }
  })()

  return (
    <div className="space-y-8">
      {data.safeMode && (
        <Notice icon={TriangleAlert} title={t`Safe mode: no component is running`}>
          <p className="text-fg-muted">
            <Trans>
              The server was started with <code>COMPONENTS=false</code>, so no component loads. You
              can still turn off or uninstall the one causing trouble here; then start the server
              without that setting.
            </Trans>
          </p>
        </Notice>
      )}
      <TrustWarning />

      <Section title={t`Installed`}>
        <InstalledTable
          installed={data.installed}
          available={data.available}
          onUpdate={(bundle) => open({ kind: "install", bundle, update: true })}
          onEnable={(component) => open({ kind: "enable", component })}
          onDisable={(component) => disable.mutate(component.id)}
          onUninstall={setUninstalling}
          onPurge={setPurging}
        />
      </Section>

      <Section title={t`Available packages`}>
        <p className="text-base text-fg-muted">
          <Trans>Packages shipped with this server, in its components folder.</Trans>
        </p>
        <AvailableList
          available={data.available}
          installed={data.installed}
          onInstall={(bundle, update) => open({ kind: "install", bundle, update })}
        />
        {data.uploads && (
          <div className="flex flex-wrap items-center gap-3">
            <input
              ref={fileInput}
              type="file"
              accept=".zip,application/zip"
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(event) => {
                const file = event.target.files?.[0]
                event.target.value = ""
                if (file === undefined) return
                if (file.size > MAX_UPLOAD_MB * 1024 * 1024) {
                  toast.error(t`A package is at most ${MAX_UPLOAD_MB} MB.`)
                  return
                }
                open({ kind: "upload", file })
              }}
            />
            <Button variant="outline" onClick={() => fileInput.current?.click()}>
              <Upload aria-hidden="true" />
              <Trans>Upload a package</Trans>
            </Button>
            <span className="text-sm text-fg-muted">
              <Trans>Uploads are on (COMPONENT_UPLOADS=true). A .zip of at most 25 MB.</Trans>
            </span>
          </div>
        )}
      </Section>

      <Notice icon={ServerCog} title={t`Several server instances`}>
        <p className="text-fg-muted">
          <Trans>
            Installing, updating, turning on and off take effect on the server instance that handled
            them. Other instances pick the change up when they restart: restart them afterwards.
            "On, not running here" marks a component this instance has not started.
          </Trans>
        </p>
      </Notice>

      <ConfirmOwnerDialog
        open={pending !== null}
        onOpenChange={(next) => {
          if (!next) setPending(null)
        }}
        title={dialog?.title ?? ""}
        description={dialog?.description ?? ""}
        confirmLabel={dialog?.label ?? ""}
        pending={confirm.isPending}
        error={confirm.error}
        onConfirm={(proof) => pending !== null && confirm.mutate({ target: pending, proof })}
      >
        <TrustWarning />
        {dialog?.permissions !== null && dialog?.permissions !== undefined && (
          <div className="space-y-1">
            <p className="text-sm font-medium text-fg-strong">{t`What its author says it does`}</p>
            <PermissionList
              permissions={dialog.permissions as ReadonlyArray<ComponentPermission>}
            />
          </div>
        )}
      </ConfirmOwnerDialog>

      <UninstallDialog
        component={uninstalling}
        onOpenChange={(next) => {
          if (!next) setUninstalling(null)
        }}
        pending={uninstall.isPending}
        onConfirm={(component) => uninstall.mutate(component.id)}
      />
      <PurgeDialog
        component={purging}
        onOpenChange={(next) => {
          if (!next) setPurging(null)
        }}
        onDone={() => {
          const name = purging?.name ?? ""
          setPurging(null)
          refresh()
          toast.success(t`The data of ${name} is deleted`)
        }}
      />
    </div>
  )
}

export function ComponentsAdminPage() {
  const { t } = useLingui()
  const me = useQuery(sessionQuery).data
  const owner = me?.role === "owner"
  const list = useQuery({ ...adminComponentsQuery, enabled: owner })
  return (
    <>
      <PageHeader
        title={t`Components`}
        description={t`Packages that add features to the workspace, such as a mail client.`}
      />
      {!owner ? (
        <EmptyState
          icon={ShieldAlert}
          title={t`Only the workspace owner manages components`}
          description={t`A component runs with the server's full access, so only the owner installs, updates or turns one off.`}
        />
      ) : list.isPending ? (
        <LoadingRows />
      ) : list.isError ? (
        <ErrorMessage error={list.error} onRetry={() => void list.refetch()} />
      ) : (
        <ManageComponents data={list.data} />
      )}
    </>
  )
}
