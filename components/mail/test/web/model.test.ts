/** The folder column's order, whatever order the server's paths give. */
import { expect, test } from "bun:test"
import { folderOrder } from "../../src/web/model.ts"
import type { Folder, FolderRole } from "../../src/web/types.ts"

const folder = (path: string, role: FolderRole | null, selectable = true): Folder => ({
  id: path,
  accountId: "a",
  path,
  name: path.split("/").at(-1) ?? path,
  role,
  selectable,
  total: 0,
  unread: 0,
  historyComplete: true,
})

test("Inbox, Drafts, Sent, Archive, Spam, Trash, then the person's own, a subfolder after its parent", () => {
  const order = folderOrder([
    folder("Archive", "archive"),
    folder("Clients", null),
    folder("Clients/Northwind", null),
    folder("Drafts", "drafts"),
    folder("INBOX", "inbox"),
    folder("INBOX/Receipts", null),
    folder("Junk", "junk"),
    folder("Projects", null),
    folder("Sent", "sent"),
    folder("Trash", "trash"),
    folder("[Gmail]", null, false),
  ])
  expect(order.map((entry) => entry.path)).toEqual([
    "INBOX",
    "INBOX/Receipts",
    "Drafts",
    "Sent",
    "Archive",
    "Junk",
    "Trash",
    "Clients",
    "Clients/Northwind",
    "Projects",
  ])
})

test("a folder whose name only starts like a role folder's stays with the person's own", () => {
  const order = folderOrder([
    folder("Sent", "sent"),
    folder("Sentinel", null),
    folder("INBOX", "inbox"),
  ])
  expect(order.map((entry) => entry.path)).toEqual(["INBOX", "Sent", "Sentinel"])
})
