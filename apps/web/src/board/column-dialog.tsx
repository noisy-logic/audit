import type { ColumnCategory } from "@audit/domain/projects/schema"
import { Button } from "@audit/kit/button"
import { Dialog } from "@audit/kit/dialog"
import { Field, Input } from "@audit/kit/field"
import { Select } from "@audit/kit/select"
import { categoryNames } from "@audit/web-core/tasks/labels"
import { CATEGORY_ORDER } from "@audit/web-core/tasks/search"
import { serverMessage } from "@audit/web-core/errors"
import { t } from "@lingui/core/macro"
import { createEffect, createSignal, createUniqueId, Show } from "solid-js"

/** What the column dialog edits: a new column, a column's name, or its limit. */
export type ColumnEdit =
  | { readonly kind: "new" }
  | { readonly kind: "rename"; readonly name: string }
  | { readonly kind: "limit"; readonly name: string; readonly limit: number | null }

export type ColumnSave =
  | { readonly kind: "new"; readonly name: string; readonly category: ColumnCategory }
  | { readonly kind: "rename"; readonly name: string }
  | { readonly kind: "limit"; readonly limit: number | null }

/** One small dialog for a board column: add one, rename it, or set its work-in-progress limit. */
export const ColumnDialog = (props: {
  edit: ColumnEdit | undefined
  onClose: () => void
  onSave: (save: ColumnSave) => Promise<unknown>
}) => {
  const formId = createUniqueId()
  const [name, setName] = createSignal("")
  const [category, setCategory] = createSignal<ColumnCategory>("in_progress")
  const [limit, setLimit] = createSignal("")
  const [pending, setPending] = createSignal(false)
  const [error, setError] = createSignal<string>()

  createEffect(() => {
    const edit = props.edit
    if (edit === undefined) return
    setName(edit.kind === "new" ? "" : edit.name)
    setCategory("in_progress")
    setLimit(edit.kind === "limit" && edit.limit !== null ? String(edit.limit) : "")
    setError(undefined)
  })

  const submit = async (event: SubmitEvent) => {
    event.preventDefault()
    const edit = props.edit
    if (edit === undefined) return
    let save: ColumnSave
    if (edit.kind === "limit") {
      const value = limit().trim()
      const number = Number(value)
      if (value !== "" && (!Number.isInteger(number) || number < 1 || number > 999)) {
        setError(t`Enter a whole number from 1 to 999, or leave it empty for no limit.`)
        return
      }
      save = { kind: "limit", limit: value === "" ? null : number }
    } else {
      if (name().trim() === "") {
        setError(t`Give the column a name.`)
        return
      }
      save =
        edit.kind === "new"
          ? { kind: "new", name: name().trim(), category: category() }
          : { kind: "rename", name: name().trim() }
    }
    setPending(true)
    try {
      await props.onSave(save)
      props.onClose()
    } catch (caught) {
      setError(serverMessage(caught) ?? t`Could not save the column. Try again.`)
    } finally {
      setPending(false)
    }
  }

  const title = () => {
    const edit = props.edit
    if (edit === undefined || edit.kind === "new") return t`New column`
    const column = edit.name
    return edit.kind === "rename" ? t`Rename ${column}` : t`Limit for ${column}`
  }

  return (
    <Dialog
      open={props.edit !== undefined}
      onOpenChange={(open) => {
        if (!open) props.onClose()
      }}
      title={title()}
      description={
        props.edit?.kind === "limit"
          ? t`The count turns red when the column holds more tasks than this. Nothing is blocked.`
          : undefined
      }
      footer={
        <>
          <Button onClick={() => props.onClose()}>{t`Cancel`}</Button>
          <Button type="submit" form={formId} variant="primary" loading={pending()}>
            {props.edit?.kind === "new" ? t`Add column` : t`Save`}
          </Button>
        </>
      }
    >
      <form id={formId} class="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
        <Show
          when={props.edit?.kind === "limit"}
          fallback={
            <>
              <Field label={t`Name`} error={error()}>
                <Input
                  value={name()}
                  maxLength={120}
                  autocomplete="off"
                  onInput={(event) => setName(event.currentTarget.value)}
                />
              </Field>
              <Show when={props.edit?.kind === "new"}>
                <Select
                  label={t`Kind of work`}
                  help={t`Tasks in a Done or Canceled column count as finished.`}
                  value={category()}
                  onChange={(value) => setCategory(value as ColumnCategory)}
                  options={CATEGORY_ORDER.map((value) => ({
                    value,
                    label: categoryNames()[value],
                  }))}
                />
              </Show>
            </>
          }
        >
          <Field label={t`Most tasks at a time`} help={t`Empty: no limit.`} error={error()}>
            <Input
              value={limit()}
              inputMode="numeric"
              autocomplete="off"
              class="w-32"
              onInput={(event) => setLimit(event.currentTarget.value)}
            />
          </Field>
        </Show>
      </form>
    </Dialog>
  )
}
