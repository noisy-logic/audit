/**
 * A place of the interface a component fills (`ComponentSlot`): the component's state decides what
 * shows. Loading draws a quiet placeholder; a component that failed to load, or whose slot threw,
 * says so with "Try again", inside the place only; one turned off says so where `offText` is
 * given (an open page) and leaves nothing otherwise; one not available for the person draws
 * nothing. The slot mounts under this place's owner, so a Solid component gets the app's query
 * client, router and kit words through its contexts.
 */
import type { SlotSource } from "@audit/component-sdk/web"
import { ErrorState } from "@audit/kit/empty"
import { Skeleton } from "@audit/kit/skeleton"
import type { ComponentState } from "@audit/web-core/extensions/host"
import { mountSlot, type SlotHandle, type SlotStatus } from "@audit/web-core/extensions/slots"
import { t } from "@lingui/core/macro"
import {
  createEffect,
  createSignal,
  getOwner,
  type JSX,
  Match,
  on,
  onCleanup,
  runWithOwner,
  Switch,
} from "solid-js"
import { fromStore } from "../lib/reactive.ts"
import { componentHost } from "./runtime.ts"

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
}

const Mount = <P,>(props: {
  readonly source: SlotSource<P>
  readonly state: Ready
  readonly props: P
  readonly class?: string
  readonly size?: "sm" | "lg"
}) => {
  const owner = getOwner()
  const [status, setStatus] = createSignal<SlotStatus>({ status: "loading" })
  const [attempt, setAttempt] = createSignal(0)
  let element: HTMLDivElement | undefined
  let handle: SlotHandle<P> | undefined
  createEffect(
    on([() => props.source, attempt], ([source]) => {
      handle?.unmount()
      if (element === undefined) return
      handle = mountSlot(
        source,
        element,
        props.props,
        props.state.context,
        setStatus,
        (mount) => runWithOwner(owner, mount) as ReturnType<typeof mount>,
      )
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
            <ErrorState
              size={props.size === "sm" ? "sm" : "base"}
              title={t`${props.state.component.name} could not load`}
              description={failed.status === "failed" ? failed.error : undefined}
              onRetry={() => setAttempt((count) => count + 1)}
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
  const ready = () => {
    const { state } = current()
    return state.status === "ready" && state.available ? state : undefined
  }
  return (
    <Switch>
      <Match when={!current().listed || current().state.status === "loading"}>
        <Skeleton class={props.size === "sm" ? "h-10 w-full" : "h-32 w-full"} />
      </Match>
      <Match when={current().state.status === "failed" && current().state} keyed>
        {(failed) => (
          <ErrorState
            size={props.size === "sm" ? "sm" : "base"}
            title={t`${nameOf(failed, props.componentId)} could not load`}
            description={failed.status === "failed" ? failed.error : undefined}
            onRetry={() => componentHost.retry(props.componentId)}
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
