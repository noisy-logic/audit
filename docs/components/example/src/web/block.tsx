import type { DocBlockProps } from "@audit/component-sdk/web"
import { useComponent } from "@audit/component-sdk/web/solid"
import { Button } from "@audit/kit/button"
import { Show } from "solid-js"
import { texts } from "./texts.ts"

/** A ```hello.greeting fence in a doc: its text as a greeting, made louder with a button. */
export const GreetingBlock = (props: DocBlockProps) => {
  const t = useComponent().messages(texts)
  return (
    <div class="x:flex x:items-center x:gap-3" title={t("block")}>
      <span>{props.source.trim()}</span>
      <Show when={props.editable}>
        <Button size="sm" onClick={() => props.onChange(`${props.source.trim()}!`)}>
          {t("louder")}
        </Button>
      </Show>
    </div>
  )
}
