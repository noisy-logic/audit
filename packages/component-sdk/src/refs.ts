/**
 * Names of tasks as people write them: `engineering#34`, and `#34` inside its own project. The host's
 * own module, so a component reads and writes them exactly as core does; see docs/components.
 */
export { findTaskRefs, parseTaskRef, shortTaskRef, taskRef } from "@audit/domain/projects/refs"
export type { TaskRefMatch, TaskRefParts } from "@audit/domain/projects/refs"
