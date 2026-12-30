/**
 * A doc's freshness review, in its properties: how often it is reviewed and by whom (its managers
 * set both), whether it is due, and Mark verified for its editors, which starts the interval
 * again. The owner is notified when it is due. Read-only people see the state in words.
 */
import type { DocDetail } from "@audit/domain/docs/schema"
import type { UserId } from "@audit/domain/ids"
import { roleAtLeast } from "@audit/domain/roles"
import { Button } from "@audit/kit/button"
import { cx, field, fieldInput, row } from "@audit/kit/recipes.ts"
import { Select } from "@audit/kit/select"
import { refusal } from "@audit/web-core/actions/run"
import {
  reviewDue,
  reviewState,
  setReviewMutation,
  verifyMutation,
} from "@audit/web-core/docs/properties"
import { membersQuery } from "@audit/web-core/queries"
import { formatDate } from "@audit/web-core/time"
import { toast } from "@audit/web-core/toast"
import { plural, t } from "@lingui/core/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/solid-query"
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  on,
  onCleanup,
  Show,
} from "solid-js"

const NO_OWNER = ""

export const DocReview = (props: { readonly doc: DocDetail }) => {
  const queryClient = useQueryClient()
  const setReview = useMutation(() => setReviewMutation(queryClient))
  const verify = useMutation(() => verifyMutation(queryClient))
  const manager = () => props.doc.myRole === "manager"
  const editor = () => roleAtLeast(props.doc.myRole, "editor")
  // A doc left open for days still turns due on time.
  const [now, setNow] = createSignal(Date.now())
  const timer = setInterval(() => setNow(Date.now()), 60_000)
  onCleanup(() => clearInterval(timer))
  const state = () => reviewState(props.doc, now())
  const members = useQuery(() => ({ ...membersQuery, enabled: manager() || state() !== "off" }))
  const ownerName = () =>
    (members.isPending ? undefined : members.data)?.find(
      (member) => member.userId === props.doc.ownerUserId,
    )?.displayName

  const [days, setDays] = createSignal(props.doc.reviewEveryDays?.toString() ?? "")
  // Saved here or elsewhere, the field shows the interval in force; any other change of the doc
  // (its text saved, its owner) leaves what is being typed alone.
  const savedDays = createMemo(() => props.doc.reviewEveryDays)
  createEffect(on(savedDays, (saved) => setDays(saved?.toString() ?? ""), { defer: true }))
  const typedDays = () => (days().trim() === "" ? null : Number(days()))
  const daysChanged = () => typedDays() !== props.doc.reviewEveryDays
  const daysValid = () => {
    const value = typedDays()
    return value === null || (Number.isInteger(value) && value >= 1 && value <= 3650)
  }
  // A button busy is disabled and drops focus, and Mark verified goes once done: focus comes
  // back to the field or the state, unless the person moved it on meanwhile.
  let daysInput: HTMLInputElement | undefined
  let statusText: HTMLSpanElement | undefined
  const refocus = (target: HTMLElement | undefined) =>
    requestAnimationFrame(() => {
      const active = document.activeElement
      if (active === null || active === document.body) target?.focus()
    })
  const save = (change: { reviewEveryDays?: number | null; ownerUserId?: UserId | null }) =>
    setReview.mutate(
      {
        docId: props.doc.id,
        reviewEveryDays:
          change.reviewEveryDays === undefined ? props.doc.reviewEveryDays : change.reviewEveryDays,
        ownerUserId: change.ownerUserId === undefined ? props.doc.ownerUserId : change.ownerUserId,
      },
      {
        onSuccess: () => toast({ tone: "success", title: t`Saved` }),
        onError: (error) => toast({ tone: "error", title: refusal(error) }),
        onSettled: () => {
          if (change.reviewEveryDays !== undefined) refocus(daysInput)
        },
      },
    )
  const saveDays = () => {
    if (daysValid() && daysChanged()) save({ reviewEveryDays: typedDays() })
  }
  const daysId = createUniqueId()
  const due = () => reviewDue(props.doc)

  const status = () => {
    switch (state()) {
      case "off":
        return t`Off`
      case "due":
        return t`Needs review`
      case "current":
        return t`Next review ${formatDate(due()!)}`
    }
  }

  return (
    <Show when={manager() || state() !== "off"}>
      <div class={cx(row.root, "items-start")}>
        <span class={cx(row.label, "flex h-8 items-center")}>{t`Review`}</span>
        <div class="flex min-w-0 flex-1 flex-col gap-1 text-sm">
          <div class="flex min-h-8 flex-wrap items-center gap-x-2 gap-y-1">
            <span
              ref={(element) => (statusText = element)}
              tabIndex={-1}
              class={cx(state() === "due" ? "font-medium text-warning" : "text-fg", "outline-none")}
            >
              {status()}
            </span>
            <Show when={state() !== "off" && props.doc.verifiedAt}>
              {(at) => <span class="text-fg-subtle">· {t`Verified ${formatDate(at())}`}</span>}
            </Show>
            <Show when={state() !== "off" && !manager()}>
              <span class="text-fg-subtle">
                ·{" "}
                {plural(props.doc.reviewEveryDays ?? 0, {
                  one: "Every day",
                  other: "Every # days",
                })}
                <Show when={ownerName()}>{(name) => <> · {name()}</>}</Show>
              </span>
            </Show>
            {/* Only once due: verifying early would just move the next date. */}
            <Show when={state() === "due" && editor()}>
              <Button
                size="sm"
                loading={verify.isPending}
                onClick={() =>
                  verify.mutate(props.doc.id, {
                    onSuccess: () => toast({ tone: "success", title: t`Marked verified` }),
                    onError: (error) => toast({ tone: "error", title: refusal(error) }),
                    // The button goes once verified: focus moves to the state it changed.
                    onSettled: () => refocus(statusText),
                  })
                }
              >
                {t`Mark verified`}
              </Button>
            </Show>
          </div>
          <Show when={manager()}>
            {/* Saved as the field is left or Enter pressed: no button comes and goes beside it. */}
            <form
              noValidate
              class="flex flex-wrap items-center gap-x-2 gap-y-1"
              onSubmit={(event) => {
                event.preventDefault()
                saveDays()
              }}
            >
              <label for={daysId} class="text-fg-subtle" aria-hidden="true">
                {t`Every`}
              </label>
              <div class={cx(field("sm"), "w-20! pointer-coarse:h-11")}>
                <input
                  ref={(element) => (daysInput = element)}
                  id={daysId}
                  type="number"
                  inputMode="numeric"
                  min="1"
                  max="3650"
                  aria-label={t`Review every (days)`}
                  aria-describedby={`${daysId}-help`}
                  aria-invalid={daysValid() ? undefined : "true"}
                  value={days()}
                  class={cx(fieldInput, "tabular-nums")}
                  onInput={(event) => setDays(event.currentTarget.value)}
                  onChange={saveDays}
                />
              </div>
              <span class="text-fg-subtle" aria-hidden="true">
                {t`days`}
              </span>
              <span class="text-fg-subtle" aria-hidden="true">
                ·
              </span>
              <span class="text-fg-subtle" aria-hidden="true">
                {t`Owner`}
              </span>
              <Select
                label={t`Review owner`}
                hideLabel
                size="sm"
                // The select shows no value for "": its option's words stand in.
                placeholder={t`No owner`}
                value={props.doc.ownerUserId ?? NO_OWNER}
                options={[
                  { value: NO_OWNER, label: t`No owner` },
                  ...((members.isPending ? undefined : members.data) ?? []).map((member) => ({
                    value: member.userId,
                    label: member.displayName,
                  })),
                ]}
                onChange={(value) => {
                  const owner = value === NO_OWNER ? null : (value as UserId)
                  if (owner !== props.doc.ownerUserId) save({ ownerUserId: owner })
                }}
              />
            </form>
            <p id={`${daysId}-help`} class={daysValid() ? "text-fg-subtle" : "text-danger"}>
              {daysValid()
                ? t`Leave empty to turn review off. The owner is notified when it is due.`
                : t`Use a whole number of days from 1 to 3650.`}
            </p>
          </Show>
        </div>
      </div>
    </Show>
  )
}
