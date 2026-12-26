import type { ComponentLayout, EmptyStateProps } from "@audit/component-sdk/web"
import type { LucideIcon } from "lucide-react"
import { EmptyState, LoadingRows, PageHeader, SettingsCard } from "../feedback.tsx"

/** The app's page parts, as components get them from `@audit/component-sdk/web`. */
export const componentLayout: ComponentLayout = {
  PageHeader,
  SettingsCard,
  // A component's icon is any component taking `className`, as a Lucide icon is.
  EmptyState: ({ icon, ...props }: EmptyStateProps) => (
    <EmptyState {...props} {...(icon === undefined ? {} : { icon: icon as LucideIcon })} />
  ),
  LoadingRows,
}
