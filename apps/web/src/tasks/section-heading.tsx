import { createContext, useContext, type JSX } from "solid-js"
import { Dynamic } from "solid-js/web"

/**
 * The level of a task's section headings (Description, Subtasks, Comments…): h2 on the task's
 * own page, under its h1; h3 in a panel, under the panel's own title.
 */
export const HeadingLevel = createContext<"h2" | "h3">("h3")

/** A task section's heading, at the level the task is shown at. */
export const SectionHeading = (props: { id?: string; children: JSX.Element }) => (
  <Dynamic
    component={useContext(HeadingLevel)}
    id={props.id}
    class="text-sm font-medium text-fg-subtle"
  >
    {props.children}
  </Dynamic>
)
