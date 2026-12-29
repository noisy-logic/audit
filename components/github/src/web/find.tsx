/**
 * Finding issues and pull requests from the palette: by words, through the provider's search with
 * the person's own GitHub account, or by address, each shown as its card would be in a task.
 */
import type { LinkPreview, PageProps } from "@audit/component-sdk/web"
import { solid } from "@audit/component-sdk/web/solid"
import { SearchField } from "@audit/kit/field"
import { createSignal, For, onCleanup, Show } from "solid-js"
import { GitHubScope, useGitHub } from "./app.tsx"
import { CardView } from "./card-view.tsx"

const Find = (props: { readonly initial: string }) => {
  const { context, t } = useGitHub()
  const [query, setQuery] = createSignal(props.initial)
  const [results, setResults] = createSignal<ReadonlyArray<LinkPreview> | null>(null)
  const [state, setState] = createSignal<"idle" | "busy" | "failed">("idle")
  let timer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => clearTimeout(timer))
  const run = async (text: string) => {
    if (text.trim() === "") return setResults(null)
    setState("busy")
    try {
      const found = /^https?:\/\//i.test(text.trim())
        ? await context.links.preview([text.trim()])
        : (await context.links.search("item", text.trim(), 20)).map((result) => ({
            url: result.url,
            key: result.key,
            view: { state: "visible" as const, card: result.card },
          }))
      setResults(found)
      setState("idle")
    } catch {
      setState("failed")
    }
  }
  // Search asks GitHub with the person's own limit: only once they stop typing.
  const change = (text: string) => {
    setQuery(text)
    clearTimeout(timer)
    timer = setTimeout(() => void run(text), 400)
  }
  if (props.initial !== "") void run(props.initial)
  return (
    <div class="gh-page">
      <p class="gh-help">{t("findHint")}</p>
      <SearchField
        aria-label={t("findLabel")}
        placeholder={t("findLabel")}
        value={query()}
        onValueChange={change}
        autofocus
      />
      <output class="gh-sr">
        {state() === "busy" ? t("searching") : state() === "failed" ? t("searchFailed") : ""}
      </output>
      <Show when={state() === "failed"}>
        <p class="gh-error">{t("searchFailed")}</p>
      </Show>
      <Show when={results()}>
        {(found) => (
          <Show when={found().length > 0} fallback={<p class="gh-help">{t("noResults")}</p>}>
            <ul class="gh-list gh-results">
              <For each={found()}>
                {(result) => (
                  <li>
                    <CardView url={result.url} view={result.view} variant="card" />
                  </li>
                )}
              </For>
            </ul>
          </Show>
        )}
      </Show>
    </div>
  )
}

const Page = (props: PageProps) => (
  <GitHubScope>
    <Find initial={props.search.get("q") ?? ""} />
  </GitHubScope>
)

export default solid(Page)
