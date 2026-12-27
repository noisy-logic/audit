import type { EnabledComponent } from "@audit/domain/components/schema"
import { useSyncExternalStore } from "react"
import { knownComponents, onKnownComponentsChange } from "@audit/web-core/extensions/known"

export const useKnownComponents = (): ReadonlyArray<EnabledComponent> =>
  useSyncExternalStore(onKnownComponentsChange, knownComponents, knownComponents)
