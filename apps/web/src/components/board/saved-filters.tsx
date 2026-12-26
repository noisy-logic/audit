import { useLingui } from "@lingui/react/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState, type FormEvent } from "react"
import { toast } from "sonner"
import { Bookmark, Plus, Trash2 } from "lucide-react"
import type { ProjectId } from "@audit/domain/ids"
import type { ListTasksQuery, SavedFilter } from "@audit/domain/tasks/schema"
import { Button } from "@audit/ui/button.tsx"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@audit/ui/dialog.tsx"
import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger,
} from "@audit/ui/menu.tsx"
import { callApi } from "@audit/web-core/api"
import { errorKind } from "@audit/web-core/errors"
import { keys, savedFiltersQuery } from "@audit/web-core/queries"
import { formValue, TextField } from "../form.tsx"

export interface SavedFiltersProps {
  readonly projectId: ProjectId
  readonly query: ListTasksQuery
  readonly onApply: (filter: ListTasksQuery) => void
}

/** Same filters, whatever the key order or how the URL spelled them. */
const sameQuery = (a: ListTasksQuery, b: ListTasksQuery) => {
  const entries = (query: ListTasksQuery) =>
    JSON.stringify(Object.entries(query).sort(([x], [y]) => (x < y ? -1 : 1)))
  return entries(a) === entries(b)
}

/**
 * Saved views as one menu: pick a view to apply its filters, save the current filters as a new
 * view, or delete one. The button names the view the filters match, if any.
 */
export function SavedFilters({ projectId, query, onApply }: SavedFiltersProps) {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const saved = useQuery(savedFiltersQuery(projectId))
  const [dialogOpen, setDialogOpen] = useState(false)
  const views = saved.data ?? []
  const current = views.find((view) => sameQuery(view.filter, query))

  const invalidate = () => queryClient.invalidateQueries({ queryKey: keys.savedFilters(projectId) })

  const create = useMutation({
    mutationFn: (name: string) =>
      callApi((api) =>
        api.tasks.createSavedFilter({ params: { projectId }, payload: { name, filter: query } }),
      ),
    onSuccess: async () => {
      setDialogOpen(false)
      await invalidate()
      toast.success(t`View saved.`)
    },
    onError: (error) => {
      toast.error(
        errorKind(error) === "validation"
          ? t`Enter a name up to 80 characters.`
          : t`Could not save the view.`,
      )
    },
  })

  const remove = useMutation({
    mutationFn: (filter: SavedFilter) =>
      callApi((api) => api.tasks.deleteSavedFilter({ params: { filterId: filter.id } })),
    onSuccess: async () => {
      await invalidate()
      toast.success(t`View deleted.`)
    },
    onError: () => {
      toast.error(t`Could not delete the view.`)
    },
  })

  const onSave = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const name = formValue(event.currentTarget, "name").trim()
    if (name.length === 0) return
    create.mutate(name)
  }

  const label = current?.name ?? t`Views`

  return (
    <>
      <Menu>
        <MenuTrigger render={<Button variant="outline" aria-label={t`Saved views: ${label}`} />}>
          <Bookmark aria-hidden="true" />
          <span className="max-w-40 truncate max-sm:sr-only">{label}</span>
        </MenuTrigger>
        <MenuContent align="end" className="w-60">
          {views.length === 0 ? (
            <MenuGroup>
              <MenuLabel>{t`Saved views`}</MenuLabel>
              <MenuItem disabled>{t`No saved views yet`}</MenuItem>
            </MenuGroup>
          ) : (
            <MenuRadioGroup
              value={current?.id ?? ""}
              onValueChange={(id) => {
                const view = views.find((candidate) => candidate.id === id)
                if (view !== undefined) onApply(view.filter)
              }}
            >
              <MenuLabel>{t`Saved views`}</MenuLabel>
              {views.map((view) => (
                <MenuRadioItem key={view.id} value={view.id}>
                  <span className="truncate">{view.name}</span>
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          )}
          <MenuSeparator />
          <MenuItem onClick={() => setDialogOpen(true)}>
            <Plus aria-hidden="true" />
            {t`Save view`}
          </MenuItem>
          {views.length > 0 && (
            <MenuSub>
              <MenuSubTrigger>
                <Trash2 aria-hidden="true" />
                {t`Delete view`}
              </MenuSubTrigger>
              <MenuSubContent>
                {views.map((view) => (
                  <MenuItem
                    key={view.id}
                    variant="destructive"
                    disabled={remove.isPending}
                    onClick={() => remove.mutate(view)}
                  >
                    <span className="truncate">{view.name}</span>
                  </MenuItem>
                ))}
              </MenuSubContent>
            </MenuSub>
          )}
        </MenuContent>
      </Menu>
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>{t`Save view`}</DialogTitle>
          </DialogHeader>
          <form onSubmit={onSave} className="space-y-4">
            <TextField name="name" label={t`Name`} maxLength={80} required />
            <DialogFooter>
              <Button type="submit" disabled={create.isPending}>
                {t`Save view`}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
