import type { EntityType } from "@audit/domain/entity"
import type { Icon } from "@audit/kit/button"
import { t } from "@lingui/core/macro"
import CircleCheck from "lucide-solid/icons/circle-check"
import FileText from "lucide-solid/icons/file-text"
import FolderKanban from "lucide-solid/icons/folder-kanban"
import Hash from "lucide-solid/icons/hash"
import MessageSquare from "lucide-solid/icons/message-square"
import Puzzle from "lucide-solid/icons/puzzle"
import User from "lucide-solid/icons/user"

const TYPE_ICONS: Readonly<Record<string, Icon>> = {
  task: CircleCheck,
  comment: CircleCheck,
  project: FolderKanban,
  board: FolderKanban,
  doc: FileText,
  folder: FileText,
  file: FileText,
  channel: Hash,
  message: MessageSquare,
  user: User,
}

/** A hit's glyph by its type; a component's own results get the puzzle piece. */
export const typeIcon = (type: string): Icon => TYPE_ICONS[type] ?? Puzzle

/** A type as the filter lists it, in the plural. */
export const typeLabel = (type: EntityType): string => {
  const labels: Readonly<Record<string, string>> = {
    task: t`Tasks`,
    comment: t`Comments`,
    project: t`Projects`,
    board: t`Boards`,
    doc: t`Docs`,
    folder: t`Folders`,
    file: t`Files`,
    channel: t`Channels`,
    message: t`Messages`,
    user: t`People`,
    team: t`Teams`,
    space: t`Spaces`,
  }
  return labels[type] ?? type
}

/** A hit's type in the singular, before its project. */
export const typeLabelOne = (type: string): string =>
  ({
    task: t`Task`,
    comment: t`Comment`,
    project: t`Project`,
    board: t`Board`,
    doc: t`Doc`,
    folder: t`Folder`,
    file: t`File`,
    channel: t`Channel`,
    message: t`Message`,
    user: t`Person`,
    team: t`Team`,
  })[type] ?? ""
