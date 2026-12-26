/**
 * Where a component's code renders: its web module loaded (with a time limit), its host provided,
 * its markup inside `[data-audit-component="<id>"]` (the scope of its stylesheet), and an error
 * boundary of its own, so a component that throws or does not load shows a readable failure with
 * a retry and never takes the page, the navigation or a doc with it.
 */
import { Trans, useLingui } from "@lingui/react/macro"
import type { ComponentWeb } from "@audit/component-sdk/web"
import { COMPONENT_SCOPE_ATTRIBUTE } from "@audit/component-sdk/shared"
import type { EnabledComponent } from "@audit/domain/components/schema"
import { Button } from "@audit/ui/button.tsx"
import { PortalScope } from "@audit/ui/portal-scope.tsx"
import { Spinner } from "@audit/ui/spinner.tsx"
import { useQuery } from "@tanstack/react-query"
import { useRouter } from "@tanstack/react-router"
import { CircleAlert } from "lucide-react"
import { Component, Suspense, useMemo, useState, type ErrorInfo, type ReactNode } from "react"
import { sessionQuery } from "@audit/web-core/queries"
import { createHost, HostProvider } from "./host-context.tsx"
import { loadComponentWeb, useComponentWeb } from "./loader.ts"

interface BoundaryProps {
  readonly componentId: string
  readonly fallback: (error: string, retry: () => void) => ReactNode
  readonly children: ReactNode
}

class ComponentBoundary extends Component<BoundaryProps, { error: string | null }> {
  override state = { error: null as string | null }

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error && error.message !== "" ? error.message : String(error) }
  }

  override componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error(`Component ${this.props.componentId} failed`, error, info.componentStack)
  }

  override render() {
    const { error } = this.state
    if (error === null) return this.props.children
    return this.props.fallback(error, () => this.setState({ error: null }))
  }
}

/** A failed component, with its message and a retry. `inline` is the compact form for blocks. */
export function ComponentFailure({
  name,
  error,
  onRetry,
  inline = false,
}: {
  readonly name: string
  readonly error: string
  readonly onRetry: () => void
  readonly inline?: boolean
}) {
  return (
    <div
      role="alert"
      className={
        inline
          ? "flex flex-wrap items-center gap-2 rounded-md border border-danger/40 bg-surface px-3 py-2 text-sm"
          : "flex flex-col items-start gap-3 rounded-lg border border-danger/40 bg-surface p-4 md:p-6"
      }
    >
      <p className="flex items-center gap-2 font-medium text-fg-strong">
        <CircleAlert aria-hidden="true" className="size-4 shrink-0 text-danger" />
        <Trans>{name} could not load</Trans>
      </p>
      <p className="min-w-0 text-sm break-words text-fg-muted">{error}</p>
      <Button size="sm" variant="outline" onClick={onRetry}>
        <Trans>Try again</Trans>
      </Button>
    </div>
  )
}

function Loading({ name }: { readonly name: string }) {
  const { t } = useLingui()
  return (
    <div className="flex items-center gap-2 p-4 text-sm text-fg-muted" aria-busy="true">
      <Spinner aria-hidden="true" />
      <span>{t`Loading ${name}…`}</span>
    </div>
  )
}

export interface ComponentFrameProps {
  readonly component: EnabledComponent
  /** What to render from the loaded module; `null` renders nothing. */
  readonly render: (web: ComponentWeb) => ReactNode
  /** Replaces the failure panel (doc blocks show their source instead). */
  readonly failure?: (error: string, retry: () => void) => ReactNode
  readonly loading?: ReactNode
  readonly className?: string | undefined
}

export function ComponentFrame({
  component,
  render,
  failure,
  loading,
  className,
}: ComponentFrameProps) {
  const { i18n } = useLingui()
  const router = useRouter()
  const me = useQuery(sessionQuery).data ?? null
  const state = useComponentWeb(component)
  // Bumped by a retry after a render error, so the component mounts afresh.
  const [generation, setGeneration] = useState(0)
  const host = useMemo(
    () =>
      me === null
        ? null
        : createHost({
            componentId: component.id,
            me,
            locale: i18n.locale,
            navigate: (to, replace) =>
              replace ? router.history.replace(to) : router.history.push(to),
          }),
    [component.id, me, i18n.locale, router],
  )
  // The component's dialogs, menus and tooltips carry its scope, so its styles reach them.
  const scope = useMemo(() => ({ [COMPONENT_SCOPE_ATTRIBUTE]: component.id }), [component.id])
  const fail = (error: string, retry: () => void) =>
    failure?.(error, retry) ?? (
      <ComponentFailure name={component.name} error={error} onRetry={retry} />
    )

  if (state.status === "failed") {
    return fail(state.error, () => void loadComponentWeb(component).catch(() => undefined))
  }
  if (state.status === "loading" || host === null) {
    return loading ?? <Loading name={component.name} />
  }
  return (
    <ComponentBoundary
      key={generation}
      componentId={component.id}
      fallback={(error, reset) =>
        fail(error, () => {
          reset()
          setGeneration((value) => value + 1)
        })
      }
    >
      <HostProvider value={host}>
        <PortalScope attributes={scope}>
          <div {...scope} className={className}>
            {/* A page the component loads when opened (`lazy(() => import(…))`) suspends here. */}
            <Suspense fallback={loading ?? <Loading name={component.name} />}>
              {render(state.web)}
            </Suspense>
          </div>
        </PortalScope>
      </HostProvider>
    </ComponentBoundary>
  )
}
