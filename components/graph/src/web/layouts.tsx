/**
 * Saved layouts of a graph: choose one, save the graph as a new one, save its places over the
 * chosen one, rename it, delete it. A layout keeps the filters and where each node is; dragged
 * nodes and every node of a chosen layout keep their place.
 */
import { Scoped } from "@audit/component-sdk/web/solid"
import { Button } from "@audit/kit/button"
import { Dialog } from "@audit/kit/dialog"
import { Field, Input } from "@audit/kit/field"
import { Menu, type MenuEntry } from "@audit/kit/menu"
import ChevronDown from "lucide-solid/icons/chevron-down"
import { createMemo, createSignal, createUniqueId, onCleanup } from "solid-js"
import { ApiError, type Layout, type LayoutSummary } from "./api.ts"
import { createQuery, keys, useGraph } from "./app.tsx"
import type { Placement } from "./canvas.ts"

/** A saved layout's places: every node it placed keeps its place. */
export const placementOf = (layout: Layout): Placement => ({
  positions: layout.positions,
  pinned: new Set(Object.keys(layout.positions)),
})

export const LayoutMenu = (props: {
  readonly projectId: string | null
  /** The chosen layout's id. */
  readonly layoutId: string | undefined
  /** The filters the graph shows now, as a layout keeps them. */
  readonly filters: () => Readonly<Record<string, string>>
  /** Where the drawn nodes are now; `undefined` while nothing is drawn. */
  readonly placement: () => Placement | undefined
  /** Shows a layout (its filters and places), or none. */
  readonly onChoose: (layout: LayoutSummary | null) => void
}) => {
  const app = useGraph()
  const t = app.t
  const layouts = createQuery(app.context, () => ({
    queryKey: keys.layouts(props.projectId),
    queryFn: () => app.api.layouts(props.projectId),
    staleTime: 30_000,
  }))
  onCleanup(
    app.context.onRealtime("layouts", () => {
      void app.context.queryClient.invalidateQueries({ queryKey: keys.layouts(props.projectId) })
    }),
  )
  const chosen = createMemo(() => layouts().data?.find((layout) => layout.id === props.layoutId))
  const [naming, setNaming] = createSignal<"new" | "rename" | null>(null)
  const [name, setName] = createSignal("")
  const [busy, setBusy] = createSignal(false)
  const nameId = createUniqueId()

  const refused = (error: unknown) =>
    app.context.toast({
      title: error instanceof ApiError && error.message !== "" ? error.message : t("refused"),
      tone: "error",
    })
  const refresh = () =>
    app.context.queryClient.invalidateQueries({ queryKey: keys.layouts(props.projectId) })

  const positions = () => {
    const placement = props.placement()
    return placement === undefined ? {} : placement.positions
  }

  const submit = async (event: SubmitEvent) => {
    event.preventDefault()
    const value = name().trim()
    if (value === "") return
    setBusy(true)
    try {
      if (naming() === "new") {
        const { id } = await app.api.saveLayout({
          projectId: props.projectId,
          name: value,
          filters: props.filters(),
          positions: positions(),
        })
        await refresh()
        const saved = layouts().data?.find((layout) => layout.id === id)
        if (saved !== undefined) props.onChoose(saved)
      } else {
        const layout = chosen()
        if (layout !== undefined) await app.api.updateLayout(layout.id, { name: value })
        await refresh()
      }
      app.context.toast({ title: t("saved"), tone: "success" })
      setNaming(null)
    } catch (error) {
      refused(error)
    } finally {
      setBusy(false)
    }
  }

  const overwrite = async (layout: LayoutSummary) => {
    try {
      const saved = await app.api.updateLayout(layout.id, {
        filters: props.filters(),
        positions: positions(),
      })
      app.context.queryClient.setQueryData(keys.layout(layout.id), saved)
      await refresh()
      app.context.toast({ title: t("saved"), tone: "success" })
    } catch (error) {
      refused(error)
    }
  }

  const remove = async (layout: LayoutSummary) => {
    const sure = await app.context.confirm({
      title: t("deleteTitle", { name: layout.name }),
      description: t("deleteDescription"),
      confirmLabel: t("delete").replace("…", ""),
      danger: true,
    })
    if (!sure) return
    try {
      await app.api.deleteLayout(layout.id)
      props.onChoose(null)
      await refresh()
      app.context.toast({ title: t("deleted"), tone: "success" })
    } catch (error) {
      refused(error)
    }
  }

  const entries = (): ReadonlyArray<MenuEntry> => {
    const list = layouts().data ?? []
    const current = chosen()
    return [
      {
        type: "radio",
        value: current?.id ?? "",
        closeOnSelect: true,
        options: [
          { value: "", label: t("automatic") },
          ...list.map((layout) => ({ value: layout.id, label: layout.name })),
        ],
        onChange: (value) => props.onChoose(list.find((layout) => layout.id === value) ?? null),
      },
      { type: "separator" },
      {
        label: t("saveNew"),
        onSelect: () => {
          setName("")
          setNaming("new")
        },
      },
      ...(current === undefined
        ? []
        : ([
            {
              label: t("overwrite", { name: current.name }),
              onSelect: () => void overwrite(current),
            },
            {
              label: t("rename"),
              onSelect: () => {
                setName(current.name)
                setNaming("rename")
              },
            },
            { type: "separator" },
            { label: t("delete"), danger: true, onSelect: () => void remove(current) },
          ] satisfies ReadonlyArray<MenuEntry>)),
    ]
  }

  return (
    <>
      <Menu
        placement="bottom-end"
        entries={entries()}
        trigger={(trigger) => (
          <Button {...trigger} trailing={ChevronDown} class="graph-layout-button">
            <span class="graph-layout-name">{chosen()?.name ?? t("layout")}</span>
          </Button>
        )}
      />
      <Dialog
        open={naming() !== null}
        onOpenChange={(open) => {
          if (!open) setNaming(null)
        }}
        title={naming() === "rename" ? t("renameLayout") : t("newLayout")}
        description={naming() === "new" ? t("pinnedHint") : undefined}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setNaming(null)}>
              {t("cancel")}
            </Button>
            <Button variant="primary" type="submit" form={nameId} loading={busy()}>
              {t("save")}
            </Button>
          </>
        }
      >
        <Scoped>
          <form id={nameId} onSubmit={(event) => void submit(event)}>
            <Field label={t("name")} required>
              <Input
                value={name()}
                maxLength={100}
                required
                autofocus
                onInput={(event) => setName(event.currentTarget.value)}
              />
            </Field>
          </form>
        </Scoped>
      </Dialog>
    </>
  )
}
