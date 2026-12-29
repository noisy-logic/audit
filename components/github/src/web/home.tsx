/**
 * GitHub's page, where its flows come back: the set-up for people who manage it, then their own
 * account; only the account for everyone else.
 */
import { ComponentApiError } from "@audit/component-sdk/web"
import { solid } from "@audit/component-sdk/web/solid"
import { Show } from "solid-js"
import { Account } from "./account.tsx"
import { type AdminView, createQuery, GitHubScope, keys, useGitHub } from "./app.tsx"
import { Setup } from "./setup.tsx"

const Home = () => {
  const { context } = useGitHub()
  // Answered 403 for whoever may not set GitHub up: they get their account only.
  const admin = createQuery(context, () => ({
    queryKey: keys.admin,
    queryFn: () =>
      context.api.json<AdminView>("GET", "/admin").catch((error: unknown) => {
        if (error instanceof ComponentApiError && error.status === 403) return null
        throw error
      }),
    retry: false,
  }))
  return (
    <Show when={admin().data !== undefined}>
      <div class="gh-stack">
        <Show when={admin().data}>{(view) => <Setup admin={view()} />}</Show>
        <Account />
      </div>
    </Show>
  )
}

const Page = () => (
  <GitHubScope>
    <Home />
  </GitHubScope>
)

export default solid(Page)
