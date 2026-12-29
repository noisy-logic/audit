import { createContext, untrack, useContext, type JSX } from "solid-js"

/**
 * The words the kit itself shows (close buttons, empty lists, counters). The kit has no message
 * catalogue: the app passes its translations through `KitProvider`, and the English defaults
 * apply where it passes none, so the kit can be used and tested on its own.
 */
export const defaultStrings = {
  close: "Close",
  cancel: "Cancel",
  confirm: "Confirm",
  discardTitle: "Discard what you typed?",
  discardText: "What you typed in this dialog will be lost.",
  discard: "Discard",
  keepEditing: "Keep editing",
  delete: "Delete",
  clear: "Clear",
  search: "Search",
  loading: "Loading",
  moreActions: "More actions",
  moreOptions: "More options",
  noResults: "No results",
  results: (count: number) => `${count} result${count === 1 ? "" : "s"}`,
  moreResults: "More were found than shown. Type more to narrow them down.",
  showOptions: "Show options",
  tryAgain: "Try again",
  dismiss: "Dismiss",
  remove: (label: string) => `Remove ${label}`,
  addFilter: "Filter",
  clearFilters: "Clear filters",
  showing: (shown: number, total: number) => `Showing ${shown} of ${total}`,
  selectedCount: (count: number) => `${count} selected`,
  selectAll: "Select all rows",
  selectRow: (label: string) => `Select ${label}`,
  sortBy: (column: string) => `Sort by ${column}`,
  pagination: "Pagination",
  previousPage: "Previous page",
  nextPage: "Next page",
  page: (page: number) => `Page ${page}`,
  breadcrumbs: "Breadcrumbs",
  switchTo: (label: string) => `Switch ${label}`,
  typeToConfirm: (name: string) => `Type ${name} to confirm`,
  increment: "Increase",
  decrement: "Decrease",
  openCalendar: "Choose date",
  previousMonth: "Previous month",
  nextMonth: "Next month",
  invalidDate: (example: string) => `Enter a date like ${example}`,
  invalidDateKept: (saved: string, example: string) =>
    `Not a date, so it stays ${saved}. Enter a date like ${example}`,
  invalidTime: "Enter a time like 14:30",
  from: "From",
  to: "To",
  copy: "Copy",
  copied: "Copied",
  resize: "Resize",
  resizePanel: "Resize panel",
  collapseSidebar: "Collapse sidebar",
  resizeSidebar: "Resize sidebar",
  expandSidebar: "Expand sidebar",
  backTo: (label: string) => `Back to ${label}`,
  notifications: "Notifications",
  toNavigate: "to navigate",
  toSelect: "to select",
  more: (count: number) => `${count} more`,
  expand: "Expand",
  collapse: "Collapse",
  moveUp: "Move up",
  moveDown: "Move down",
  moved: (label: string, target: string) => `Moved ${label} into ${target}`,
  overLimit: "over the limit",
  expandColumn: (column: string) => `Expand ${column}`,
  collapseColumn: (column: string) => `Collapse ${column}`,
  addTo: (column: string) => `Add a task to ${column}`,
  columnOptions: (column: string) => `${column} options`,
  noTasks: "No tasks",
  priority: (priority: string) => `Priority: ${priority}`,
  overdue: "overdue",
  subtasks: (done: number, total: number) => `${done} of ${total} subtasks done`,
  comments: (count: number) => `${count} comment${count === 1 ? "" : "s"}`,
}

export type KitStrings = typeof defaultStrings

const StringsContext = createContext<KitStrings>(defaultStrings)

/** Gives the kit's components the app's translations, read once: an app that switches language remounts. */
export const KitProvider = (props: { strings?: Partial<KitStrings>; children: JSX.Element }) => (
  <StringsContext.Provider value={untrack(() => ({ ...defaultStrings, ...props.strings }))}>
    {props.children}
  </StringsContext.Provider>
)

export const useStrings = () => useContext(StringsContext)
