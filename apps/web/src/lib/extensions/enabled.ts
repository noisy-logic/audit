import type { EnabledComponent } from "@audit/domain/components/schema"
import { useQuery } from "@tanstack/react-query"
import { enabledComponentsQuery, NO_COMPONENTS } from "@audit/web-core/extensions/enabled"

export const useEnabledComponents = (): ReadonlyArray<EnabledComponent> =>
  useQuery(enabledComponentsQuery).data ?? NO_COMPONENTS
