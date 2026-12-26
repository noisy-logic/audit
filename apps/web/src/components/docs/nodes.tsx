import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import type { NodeViewProps } from "@tiptap/react"
import { NodeViewWrapper, ReactNodeViewRenderer } from "@tiptap/react"
import { useLingui } from "@lingui/react/macro"
import type { TaskId } from "@audit/domain/ids"
import { TaskEmbed as TaskEmbedNode, FileAttachment as FileNode } from "@audit/editor/extensions"
import { taskDetailQuery } from "@audit/web-core/queries"
import { taskHref } from "@audit/web-core/entity-links"
import { formatDate } from "@audit/web-core/format"

const stringAttr = (props: NodeViewProps, name: string): string => {
  const value: unknown = props.node.attrs[name]
  return typeof value === "string" ? value : ""
}

const CARD = "rounded-md border p-3 text-sm"

/** A live task card: key, title and due date read from the task. Used by the editor and renderer. */
export const TaskEmbedCard = ({ taskId }: { readonly taskId: TaskId }) => {
  const { t } = useLingui()
  const { data, isPending, isError } = useQuery({
    ...taskDetailQuery(taskId),
    enabled: taskId !== "",
  })
  if (isPending) return <div className={CARD}>…</div>
  if (isError || data === undefined) {
    return <div className={`${CARD} text-fg-muted`}>{t`Task unavailable`}</div>
  }
  return (
    <div className={CARD}>
      <Link
        to={taskHref(data.projectKey, data.key.slice(data.key.lastIndexOf("-") + 1))}
        className="rich-link font-medium"
      >
        {data.key}
      </Link>{" "}
      {data.title}
      <div className="text-fg-muted mt-1 text-xs">
        {data.dueAt === null
          ? t`No due date`
          : // A due date is a day, stored as its UTC midnight.
            t`Due ${formatDate(data.dueAt, "UTC")}`}
      </div>
    </div>
  )
}

const formatSize = (bytes: number) => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1048576).toFixed(1)} MB`
}

/** A stored file with its name (and size, when known), downloaded from `/files/<id>`. */
export const FileAttachmentCard = ({
  fileId,
  name,
  size,
}: {
  readonly fileId: string
  readonly name: string
  readonly size?: number
}) => {
  const { t } = useLingui()
  return (
    <div className="flex max-w-full items-center gap-2 rounded-md border p-2 text-sm">
      <a
        href={`/files/${encodeURIComponent(fileId)}`}
        download={name}
        className="rich-link min-w-0 truncate"
      >
        {name || t`Attachment`}
      </a>
      {size !== undefined && (
        <span className="text-fg-muted shrink-0 text-xs">{formatSize(size)}</span>
      )}
    </div>
  )
}

const TaskEmbedView = (props: NodeViewProps) => (
  <NodeViewWrapper contentEditable={false}>
    <TaskEmbedCard taskId={stringAttr(props, "taskId") as TaskId} />
  </NodeViewWrapper>
)

const FileAttachmentView = (props: NodeViewProps) => (
  <NodeViewWrapper contentEditable={false}>
    <FileAttachmentCard
      fileId={stringAttr(props, "fileId")}
      name={stringAttr(props, "name")}
      size={Number(props.node.attrs["size"]) || 0}
    />
  </NodeViewWrapper>
)

export const taskEmbedNode = TaskEmbedNode.extend({
  addNodeView() {
    return ReactNodeViewRenderer(TaskEmbedView)
  },
})

export const fileAttachmentNode = FileNode.extend({
  addNodeView() {
    return ReactNodeViewRenderer(FileAttachmentView)
  },
})
