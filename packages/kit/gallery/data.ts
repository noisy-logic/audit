/** Realistic content for the gallery: names, tasks and projects of a small product team. */

export const people = [
  {
    id: "ana",
    name: "Ana Ribeiro",
    email: "ana.ribeiro@northwind.dev",
    role: "Owner",
    team: "Platform",
    lastSeen: "Online",
  },
  {
    id: "bruno",
    name: "Bruno Carvalho",
    email: "bruno@northwind.dev",
    role: "Admin",
    team: "Platform",
    lastSeen: "12 min ago",
  },
  {
    id: "chen",
    name: "Chen Wei",
    email: "chen.wei@northwind.dev",
    role: "Member",
    team: "Design",
    lastSeen: "2 h ago",
  },
  {
    id: "dara",
    name: "Dara Okafor",
    email: "dara.okafor@northwind.dev",
    role: "Member",
    team: "Support",
    lastSeen: "Yesterday",
  },
  {
    id: "elif",
    name: "Elif Şahin",
    email: "elif.sahin@northwind.dev",
    role: "Member",
    team: "Design",
    lastSeen: "3 days ago",
  },
  {
    id: "farid",
    name: "Farid Haddad",
    email: "farid@contractor.io",
    role: "Guest",
    team: "—",
    lastSeen: "Never",
  },
  {
    id: "greta",
    name: "Greta Lindqvist",
    email: "greta.lindqvist@northwind.dev",
    role: "Member",
    team: "Growth",
    lastSeen: "1 h ago",
  },
  {
    id: "hiro",
    name: "Hiroshi Tanaka",
    email: "hiro@northwind.dev",
    role: "Admin",
    team: "Support",
    lastSeen: "Online",
  },
]

export const statuses = [
  { value: "todo", label: "To do" },
  { value: "in-progress", label: "In progress" },
  { value: "review", label: "In review" },
  { value: "blocked", label: "Blocked" },
  { value: "done", label: "Done" },
]

export type Task = {
  id: string
  key: string
  title: string
  status: "todo" | "in-progress" | "review" | "blocked" | "done"
  priority: "low" | "medium" | "high" | "urgent"
  assignee: string
  project: string
  due: string
  points: number
}

export const tasks: ReadonlyArray<Task> = [
  {
    id: "1",
    key: "web#128",
    title: "Move the pricing table to the new grid",
    status: "in-progress",
    priority: "high",
    assignee: "chen",
    project: "Website",
    due: "2026-03-14",
    points: 3,
  },
  {
    id: "2",
    key: "web#131",
    title: "Redirect the old /plans URLs",
    status: "todo",
    priority: "medium",
    assignee: "bruno",
    project: "Website",
    due: "2026-03-18",
    points: 1,
  },
  {
    id: "3",
    key: "api#77",
    title: "Rate limits for the public search endpoint",
    status: "review",
    priority: "urgent",
    assignee: "ana",
    project: "Platform",
    due: "2026-03-12",
    points: 5,
  },
  {
    id: "4",
    key: "support#40",
    title: "Macro for refund requests in Portuguese",
    status: "done",
    priority: "low",
    assignee: "dara",
    project: "Support",
    due: "2026-03-09",
    points: 2,
  },
  {
    id: "5",
    key: "web#133",
    title: "Hero illustration for the relaunch, dark variant",
    status: "blocked",
    priority: "medium",
    assignee: "elif",
    project: "Website",
    due: "2026-03-20",
    points: 3,
  },
  {
    id: "6",
    key: "growth#12",
    title: "Trial-to-paid funnel by acquisition channel",
    status: "in-progress",
    priority: "high",
    assignee: "greta",
    project: "Growth",
    due: "2026-03-16",
    points: 8,
  },
  {
    id: "7",
    key: "api#79",
    title: "Webhook signatures over the raw body",
    status: "todo",
    priority: "urgent",
    assignee: "hiro",
    project: "Platform",
    due: "2026-03-13",
    points: 3,
  },
  {
    id: "8",
    key: "support#42",
    title: "Escalation path for enterprise accounts outside business hours",
    status: "todo",
    priority: "medium",
    assignee: "dara",
    project: "Support",
    due: "2026-03-25",
    points: 2,
  },
  {
    id: "9",
    key: "web#135",
    title: "Cookie banner copy in Spanish",
    status: "review",
    priority: "low",
    assignee: "chen",
    project: "Website",
    due: "2026-03-15",
    points: 1,
  },
  {
    id: "10",
    key: "api#81",
    title: "Pagination cursors for the audit log",
    status: "done",
    priority: "medium",
    assignee: "bruno",
    project: "Platform",
    due: "2026-03-08",
    points: 5,
  },
  {
    id: "11",
    key: "growth#15",
    title: "Referral credits experiment, second round",
    status: "todo",
    priority: "low",
    assignee: "greta",
    project: "Growth",
    due: "2026-04-02",
    points: 3,
  },
  {
    id: "12",
    key: "web#137",
    title: "Lighthouse budget in CI for the marketing site",
    status: "in-progress",
    priority: "medium",
    assignee: "ana",
    project: "Website",
    due: "2026-03-19",
    points: 2,
  },
]

export const personName = (id: string) => people.find((person) => person.id === id)?.name ?? id

export const statusLabel = (value: string) =>
  statuses.find((status) => status.value === value)?.label ?? value

/** The sample's "today", so the pages read the same whenever they are opened. */
export const today = "2026-03-13"

/** A date as the app shows it: "14 Mar", with the year only when it is not this year's. */
export const formatDay = (iso: string) => {
  const date = new Date(`${iso}T00:00:00Z`)
  const sameYear = iso.slice(0, 4) === today.slice(0, 4)
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: sameYear ? undefined : "numeric",
    timeZone: "UTC",
  }).format(date)
}
