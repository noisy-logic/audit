/**
 * A place of the interface a component fills (`ComponentSlot`): the component's state decides what
 * shows. Loading draws a quiet placeholder; a component that failed to load, or whose slot threw,
 * says so with "Try again", inside the place only; one turned off says so where `offText` is
 * given (an open page) and leaves nothing otherwise; one not available for the person draws
 * nothing. Code that could not be downloaded offline (never opened before, or no service worker)
 * says it opens once back online, and does when the connection returns. The slot mounts under this
 * place's owner, so a Solid component gets the app's query client, router and kit words through
 * its contexts.
 */
import type { SlotSource } from "@audit/component-sdk/web"
import { ErrorState } from "@audit/kit/empty"
import { Skeleton } from "@audit/kit/skeleton"
import type { ComponentState } from "@audit/web-core/extensions/host"
import { mountSlot, type SlotHandle, type SlotStatus } from "@audit/web-core/extensions/slots"
import { t } from "@lingui/core/macro"
import {
  catchError,
  createComponent,
  createEffect,
  createMemo,
  createSignal,
  getOwner,
  type JSX,
  Match,
  on,
  onCleanup,
  type Owner,
  runWithOwner,
  Suspense,
  Switch,
} from "solid-js"
import { fromStore, useOnline } from "../lib/reactive.ts"
import { componentHost } from "./runtime.ts"
import { componentListFailed, retryComponentList } from "./watch.ts"

/**
 * What a place says when its code did not load: offline, that it opens once back online, and it
 * loads again by itself then (`retry`); otherwise the error, with "Try again".
 */
const LoadFailed = (props: {
  readonly name: string
  readonly error: string | undefined
  readonly size: "sm" | "lg" | undefined
  readonly retry: () => void
}) => {
  const online = useOnline()
  // Offline when it failed: the browser never had the file. Kept, so the message does not turn
  // into an error for the moment the connection is back and the retry runs.
  const offline = !online()
  createEffect(on(online, (now) => now && offline && props.retry(), { defer: true }))
  return (
    <ErrorState
      size={props.size === "sm" ? "sm" : "base"}
      title={
        offline
          ? props.size === "sm"
            ? t`Not available offline.`
            : t`This page is not available offline.`
          : t`${props.name} could not load`
      }
      description={offline ? t`It opens once you are back online.` : props.error}
      onRetry={offline ? undefined : props.retry}
    />
  )
}

/** A component's state as a signal. */
export const useComponentState = (componentId: () => string) => {
  const listed = fromStore(componentHost.listed)
  const states = fromStore(componentHost.states)
  return () => {
    states()
    return { listed: listed(), state: componentHost.state(componentId()).get() }
  }
}

/** The name an open place calls a component by. */
export const nameOf = (state: ComponentState, fallback: string) =>
  state.status === "off" ? (state.name ?? fallback) : state.component.name

type Ready = Extract<ComponentState, { status: "ready" }>

/**
 * The `wrap` of `mountSlot` for one place: a slot runs under `owner`, the place's, so a Solid
 * component gets the app's contexts. Solid sends what throws under an owner to the nearest error
 * boundary, the page's, which would replace the whole page: an owner of the place's own catches it
 * instead. The same goes for waiting: a component that reads what is still loading (its texts, its
 * code) would suspend the page, which takes the page off the screen for a moment and the focus with
 * it, so the place is a `Suspense` of its own. A throw while mounting or updating goes back to `mountSlot`, one later (from an effect of
 * the component) fails the place alone.
 */
export const createSlotOwner = (owner: Owner | null) => {
  let boundary: Owner | null = null
  let running = false
  // What threw while running, kept apart from what throws later.
  const thrown: unknown[] = []
  let failLater: (error: unknown) => void = () => {}
  runWithOwner(owner, () =>
    catchError(
      () => {
        createComponent(Suspense, {
          get children() {
            boundary = getOwner()
            return null
          },
        })
      },
      (error) => {
        if (running) thrown.push(error)
        else failLater(error)
      },
    ),
  )
  return <A,>(mount: () => A, fail: (error: unknown) => void): A => {
    failLater = fail
    running = true
    thrown.length = 0
    const result = runWithOwner(boundary, mount)
    running = false
    if (thrown.length > 0) throw thrown[0]
    return result as A
  }
}

export interface ComponentSlotProps<P> {
  readonly componentId: string
  /** The slot in a ready component's web module, if it has one. */
  readonly pick: (state: Ready) => SlotSource<P> | undefined
  readonly props: P
  /** Said where the component is off: an open page says it was turned off. */
  readonly offText?: (name: string) => string
  /** What shows when the component has no such slot. */
  readonly missing?: JSX.Element
  readonly class?: string
  /** `lg` on a page, `sm` in a panel or a card. */
  readonly size?: "sm" | "lg"
  /**
   * Draws it while the component is not available for the person too, when this says so: its
   * workspace settings, its person's own settings after they turned it off.
   */
  readonly unavailable?: (state: Ready) => boolean
}

const Mount = <P,>(props: {
  readonly source: SlotSource<P>
  readonly state: Ready
  readonly props: P
  readonly class?: string
  readonly size?: "sm" | "lg"
}) => {
  const wrap = createSlotOwner(getOwner())
  const [status, setStatus] = createSignal<SlotStatus>({ status: "loading" })
  const [attempt, setAttempt] = createSignal(0)
  let element: HTMLDivElement | undefined
  let handle: SlotHandle<P> | undefined
  createEffect(
    on([() => props.source, attempt], ([source]) => {
      handle?.unmount()
      if (element === undefined) return
      handle = mountSlot(source, element, props.props, props.state.context, setStatus, wrap)
    }),
  )
  createEffect(
    on(
      () => props.props,
      (next) => handle?.update(next),
      { defer: true },
    ),
  )
  onCleanup(() => handle?.unmount())
  return (
    <>
      <Switch>
        <Match when={status().status === "loading"}>
          <Skeleton class={props.size === "sm" ? "h-10 w-full" : "h-32 w-full"} />
        </Match>
        <Match when={status().status === "failed" && status()} keyed>
          {(failed) => (
            <LoadFailed
              name={props.state.component.name}
              error={failed.status === "failed" ? failed.error : undefined}
              size={props.size}
              retry={() => setAttempt((count) => count + 1)}
            />
          )}
        </Match>
      </Switch>
      <div
        ref={(node) => (element = node)}
        class={props.class}
        hidden={status().status === "failed"}
      />
    </>
  )
}

export const ComponentSlot = <P,>(props: ComponentSlotProps<P>) => {
  const current = useComponentState(() => props.componentId)
  const listFailed = fromStore(componentListFailed)
  const online = useOnline()
  // One context for each start of the component: with the same one the slot stays as it is. Its
  // settings page is not drawn again, with what is being typed in it, as they make it available.
  const ready = createMemo(
    () => {
      const { state } = current()
      if (state.status !== "ready") return undefined
      return state.available || props.unavailable?.(state) === true ? state : undefined
    },
    undefined,
    { equals: (before, now) => before?.context === now?.context },
  )
  return (
    <Switch>
      {/* Which components there are is not known: nothing is said to be off. */}
      <Match when={!current().listed && (listFailed() || !online())}>
        <LoadFailed
          name={props.componentId}
          error={undefined}
          size={props.size}
          retry={retryComponentList}
        />
      </Match>
      <Match when={!current().listed || current().state.status === "loading"}>
        <Skeleton class={props.size === "sm" ? "h-10 w-full" : "h-32 w-full"} />
      </Match>
      <Match when={current().state.status === "failed" && current().state} keyed>
        {(failed) => (
          <LoadFailed
            name={nameOf(failed, props.componentId)}
            error={failed.status === "failed" ? failed.error : undefined}
            size={props.size}
            retry={() => componentHost.retry(props.componentId)}
          />
        )}
      </Match>
      <Match when={current().state.status === "off" && props.offText}>
        {(offText) => (
          <ErrorState
            size={props.size === "sm" ? "sm" : "base"}
            title={offText()(nameOf(current().state, props.componentId))}
          />
        )}
      </Match>
      <Match when={ready()} keyed>
        {(state) => {
          const source = () => props.pick(state)
          return (
            <Switch fallback={props.missing}>
              <Match when={source()} keyed>
                {(found) => (
                  <Mount
                    source={found}
                    state={state}
                    props={props.props}
                    class={props.class}
                    size={props.size}
                  />
                )}
              </Match>
            </Switch>
          )
        }}
      </Match>
    </Switch>
  )
}
