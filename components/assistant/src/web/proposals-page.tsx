/**
 * The changes the assistant proposed to the person: those that wait first, then the decided ones.
 * A notification about one opens here with `?proposal=<id>`, that card first and focused.
 */
import type { PageProps } from "@audit/component-sdk/web"
import { solid } from "@audit/component-sdk/web/solid"
import { EmptyState } from "@audit/kit/empty"
import { Skeleton } from "@audit/kit/skeleton"
import CircleCheck from "lucide-solid/icons/circle-check"
import { createMemo, For, onCleanup, Show } from "solid-js"
import { keys, type Proposal } from "./api.ts"
import { createQuery, useAssistant } from "./app.tsx"
import { ProposalCard } from "./proposal.tsx"

const ProposalsPage = (props: PageProps) => {
  const { context, t } = useAssistant()
  const proposals = createQuery(context, () => ({
    queryKey: keys.proposals,
    queryFn: () => context.api.json<ReadonlyArray<Proposal>>("GET", "/proposals"),
  }))
  onCleanup(context.onRealtime("proposals", () => void proposals().refetch()))
  const wanted = () => props.params.id ?? props.search.get("proposal")
  const groups = createMemo(() => {
    const all = proposals().data ?? []
    const first = all.filter((proposal) => proposal.id === wanted())
    const rest = all.filter((proposal) => proposal.id !== wanted())
    return {
      waiting: [...first, ...rest].filter((proposal) => proposal.status === "pending"),
      decided: [...first, ...rest].filter((proposal) => proposal.status !== "pending"),
    }
  })
  return (
    <div class="ai-page">
      <Show when={proposals().data !== undefined} fallback={<Skeleton class="h-32 w-full" />}>
        <Show
          when={(proposals().data ?? []).length > 0}
          fallback={
            <EmptyState
              icon={CircleCheck}
              title={t("noProposals")}
              description={t("noProposalsHelp")}
            />
          }
        >
          <section class="ai-page-group" aria-labelledby="ai-waiting">
            <h2 id="ai-waiting" class="ai-page-heading">
              {t("waitingHeading", { count: groups().waiting.length })}
            </h2>
            <Show
              when={groups().waiting.length > 0}
              fallback={<p class="ai-quiet">{t("nothingWaits")}</p>}
            >
              <For each={groups().waiting}>
                {(proposal) => <ProposalCard proposal={proposal} />}
              </For>
            </Show>
          </section>
          <Show when={groups().decided.length > 0}>
            <section class="ai-page-group" aria-labelledby="ai-decided">
              <h2 id="ai-decided" class="ai-page-heading">
                {t("decidedHeading")}
              </h2>
              <For each={groups().decided}>
                {(proposal) => <ProposalCard proposal={proposal} />}
              </For>
            </section>
          </Show>
        </Show>
      </Show>
    </div>
  )
}

export default solid(ProposalsPage)
