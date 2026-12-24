import { lazy, Suspense, type ComponentProps } from "react"

// The panel brings the rich-text editor; boards and lists load it only once a task opens.
const TaskSheet = lazy(() =>
  import("./task-sheet.tsx").then((module) => ({ default: module.TaskSheet })),
)

/** `TaskSheet`, loaded on first open and mounted only while a task is open. */
export function LazyTaskSheet(props: ComponentProps<typeof TaskSheet>) {
  if (props.number === undefined) return null
  return (
    <Suspense fallback={null}>
      <TaskSheet {...props} />
    </Suspense>
  )
}
