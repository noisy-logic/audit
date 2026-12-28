/**
 * A component's stylesheet loads before the first place of it is drawn (a page, a section, a
 * block), not with its entry module: a component that only adds a badge or a command to a screen
 * costs that screen none of its styles. The app's component host says how (`setComponentStyles`).
 */
let load: (componentId: string) => Promise<void> = () => Promise.resolve()

export const setComponentStyles = (next: (componentId: string) => Promise<void>): void => {
  load = next
}

/** Settles once the component's stylesheet is in the page (or could not load). */
export const componentStyle = (componentId: string): Promise<void> => load(componentId)
