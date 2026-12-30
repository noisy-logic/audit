/**
 * Who may open a doc, in its properties: the "Restricted" switch for its managers, what it means in
 * words, and for owners and admins the people the server says can open it. Granting access stays
 * where it was; this only restricts the doc or opens it to its folder again.
 */
import type { DocDetail } from "@audit/domain/docs/schema"
import type { ResourceRole } from "@audit/domain/roles"
import { Switch } from "@audit/kit/choice"
import { cx, link, row } from "@audit/kit/recipes.ts"
import { callApi } from "@audit/web-core/api"
import { restrictItemMutation } from "@audit/web-core/docs/explorer-mutations"
import { keys, membersQuery } from "@audit/web-core/queries"
import { toast } from "@audit/web-core/toast"
import { t } from "@lingui/core/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/solid-query"
import Lock from "lucide-solid/icons/lock"
import { createSignal, For, Match, Show, Switch as Branch } from "solid-js"

const roleName = (role: ResourceRole): string => {
  switch (role) {
    case "viewer":
      return t`Can view`
    case "commenter":
      return t`Can comment`
    case "editor":
      return t`Can edit`
    case "manager":
      return t`Manages`
  }
}

/** The people who can open the doc, as the server's access review lists them. */
const Readers = (props: { readonly docId: string }) => {
  const review = useQuery(() => ({
    queryKey: keys.adminAccessItem(props.docId),
    queryFn: () =>
      callApi((api) => api.admin.accessItem({ params: { entityId: props.docId as never } })),
  }))
  const members = useQuery(() => membersQuery)
  const nameOf = (userId: string) =>
    (members.isPending ? undefined : members.data)?.find((member) => member.userId === userId)
      ?.displayName ?? "…"
  return (
    <Branch>
      <Match when={review.isPending}>
        <p class="text-sm text-fg-subtle">{t`Loading…`}</p>
      </Match>
      <Match when={review.isError}>
        <p class="text-sm text-danger">{t`Who can open it could not be loaded.`}</p>
      </Match>
      <Match when={review.data}>
        {(data) => (
          <ul aria-label={t`People who can open this doc`} class="flex flex-col">
            <For each={data().effective}>
              {(person) => (
                <li class="flex min-h-7 items-center justify-between gap-3 text-sm">
                  <span class="min-w-0 truncate" dir="auto">
                    {nameOf(person.userId)}
                  </span>
                  <span class="shrink-0 text-fg-subtle">{roleName(person.role)}</span>
                </li>
              )}
            </For>
          </ul>
        )}
      </Match>
    </Branch>
  )
}

export const DocAccess = (props: {
  readonly doc: DocDetail
  /** Holds `access.override`: may ask the server who can open the doc. */
  readonly reviewer: boolean
}) => {
  const queryClient = useQueryClient()
  const restrict = useMutation(() => restrictItemMutation(queryClient))
  const [listed, setListed] = createSignal(false)
  const manager = () => props.doc.myRole === "manager"
  const change = (restricted: boolean) =>
    restrict.mutate(
      { kind: "doc", id: props.doc.id, restricted },
      {
        onError: () => toast({ tone: "error", title: t`The doc's access could not be changed.` }),
      },
    )
  // Last in the properties and on one line: the text comes first, access is rarely changed.
  return (
    <div class={cx(row.root, "items-start")}>
      <span class={cx(row.label, "flex h-8 items-center")}>{t`Access`}</span>
      <div class="flex min-w-0 flex-1 flex-col gap-1">
        <div class="flex min-h-8 flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <Show
            when={manager()}
            fallback={
              <span class="flex items-center gap-1.5">
                <Show when={props.doc.restricted}>
                  <Lock size={12} aria-hidden="true" class="text-fg-subtle" />
                </Show>
                {props.doc.restricted ? t`Restricted` : t`Open`}
              </span>
            }
          >
            <Switch
              label={t`Restricted`}
              checked={props.doc.restricted}
              disabled={restrict.isPending}
              onChange={change}
              class="[&_label]:text-sm"
            />
          </Show>
          <span class="text-fg-subtle">
            {props.doc.restricted
              ? t`Only people given access, owners and admins.`
              : t`Same as its folder.`}
          </span>
          {/* One button that stays: it showed the list and went, and focus fell to the page. */}
          <Show when={props.reviewer}>
            <button
              type="button"
              class={cx(link, "pointer-coarse:min-h-11")}
              aria-expanded={listed()}
              onClick={() => setListed((shown) => !shown)}
            >
              {listed() ? t`Hide who can open it` : t`Who can open it`}
            </button>
          </Show>
        </div>
        <Show when={props.reviewer && listed()}>
          <Readers docId={props.doc.id} />
        </Show>
      </div>
    </div>
  )
}
