import type { PageProps } from "@audit/component-sdk/web"
import { solid, useComponent } from "@audit/component-sdk/web/solid"
import { Button } from "@audit/kit/button"
import { createResource, Show } from "solid-js"
import { texts } from "./texts.ts"

interface Greeting {
  readonly text: string
  readonly visits: number
}

/** Hello's page: the greeting from its server, and how often this person came. */
export const HelloPage = (_props: PageProps) => {
  const hello = useComponent()
  const t = hello.messages(texts)
  const [greeting, { refetch }] = createResource(() => hello.api.json<Greeting>("GET", "/greeting"))
  return (
    <Show when={greeting()}>
      {(current) => (
        <div class="x:flex x:flex-col x:items-start x:gap-4">
          <p class="x:text-2xl">{current().text}</p>
          <p>
            {t("visits")}: {current().visits}
          </p>
          <Button onClick={() => void refetch()}>{t("again")}</Button>
        </div>
      )}
    </Show>
  )
}

export default solid(HelloPage)
