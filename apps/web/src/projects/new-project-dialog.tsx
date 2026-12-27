import type { ProjectSummary } from "@audit/domain/projects/schema"
import { Button } from "@audit/kit/button"
import { RadioGroup } from "@audit/kit/choice"
import { Dialog } from "@audit/kit/dialog"
import { Field, Input } from "@audit/kit/field"
import { callApi } from "@audit/web-core/api"
import { errorKind, validationField } from "@audit/web-core/errors"
import { FIELD_LIMITS } from "@audit/web-core/forms"
import { keys } from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { useQueryClient } from "@tanstack/solid-query"
import { createSignal, createUniqueId, Show } from "solid-js"

/**
 * A key from a project name: the first letters of its words (`Website relaunch` → `WR`), or the
 * start of a single word (`Platform` → `PLAT`), in capitals, 2 to 6 letters.
 */
export const suggestKey = (name: string): string => {
  const words = name
    .normalize("NFD")
    .replace(/[^A-Za-z\s]/g, "")
    .split(/\s+/)
    .filter((word) => word !== "")
  const key =
    words.length > 1 ? words.map((word) => word[0]).join("") : (words[0] ?? "").slice(0, 4)
  return key.toUpperCase().slice(0, FIELD_LIMITS.projectKeyMax)
}

/** "New project": a name, its key (suggested from the name), and who can see it. */
export const NewProjectDialog = (props: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreated: (project: ProjectSummary) => void
}) => {
  const queryClient = useQueryClient()
  const formId = createUniqueId()
  const [name, setName] = createSignal("")
  const [key, setKey] = createSignal("")
  const [keyEdited, setKeyEdited] = createSignal(false)
  const [visibility, setVisibility] = createSignal<"workspace" | "restricted">("workspace")
  const [pending, setPending] = createSignal(false)
  const [errors, setErrors] = createSignal<{ key?: string; name?: string; form?: string }>({})

  const reset = () => {
    setName("")
    setKey("")
    setKeyEdited(false)
    setVisibility("workspace")
    setErrors({})
  }

  const submit = async (event: SubmitEvent) => {
    event.preventDefault()
    if (!/^[A-Z]{2,6}$/.test(key())) {
      setErrors({ key: t`Use 2 to 6 capital letters, like ENG.` })
      return
    }
    setPending(true)
    setErrors({})
    try {
      const project = await callApi((api) =>
        api.projects.create({
          payload: { key: key(), name: name().trim(), visibility: visibility() },
        }),
      )
      await queryClient.invalidateQueries({ queryKey: keys.projects })
      props.onOpenChange(false)
      reset()
      props.onCreated(project)
    } catch (error) {
      setErrors(
        errorKind(error) === "conflict"
          ? { key: t`Another project uses this key. Pick another.` }
          : validationField(error) === "name"
            ? { name: t`Give the project a name of up to 120 characters.` }
            : errorKind(error) === "forbidden"
              ? { form: t`You cannot create projects in this workspace.` }
              : { form: t`Could not create the project. Try again.` },
      )
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) reset()
        props.onOpenChange(open)
      }}
      title={t`New project`}
      description={t`A project holds a board of tasks and the people working on them.`}
      size="md"
      footer={
        <>
          <Button onClick={() => props.onOpenChange(false)}>{t`Cancel`}</Button>
          <Button type="submit" form={formId} variant="primary" loading={pending()}>
            {t`Create project`}
          </Button>
        </>
      }
    >
      <form id={formId} class="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
        <Field label={t`Name`} error={errors().name}>
          <Input
            value={name()}
            maxLength={FIELD_LIMITS.projectName}
            required
            autocomplete="off"
            onInput={(event) => {
              setName(event.currentTarget.value)
              if (!keyEdited()) setKey(suggestKey(event.currentTarget.value))
            }}
          />
        </Field>
        <Field
          label={t`Key`}
          help={t`2 to 6 capital letters. Tasks are numbered with it: ${key() || "ENG"}-12.`}
          error={errors().key}
        >
          <Input
            value={key()}
            maxLength={FIELD_LIMITS.projectKeyMax}
            required
            autocomplete="off"
            spellcheck={false}
            class="w-40 font-mono uppercase"
            onInput={(event) => {
              setKeyEdited(true)
              setKey(event.currentTarget.value.toUpperCase().replace(/[^A-Z]/g, ""))
            }}
          />
        </Field>
        <RadioGroup
          label={t`Who can see it`}
          value={visibility()}
          onChange={(value) => setVisibility(value as "workspace" | "restricted")}
          options={[
            {
              value: "workspace",
              label: t`Everyone in the workspace`,
            },
            {
              value: "restricted",
              label: t`Only people added to it`,
              description: t`Admins see it exists, not what is inside.`,
            },
          ]}
        />
        <Show when={errors().form}>
          <p role="alert" class="text-sm text-danger">
            {errors().form}
          </p>
        </Show>
      </form>
    </Dialog>
  )
}
