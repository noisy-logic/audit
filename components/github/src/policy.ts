/**
 * The workspace's settings: which Enterprise hosts are known, which GitHub accounts installations
 * may belong to, and who may connect a GitHub account. Hosts are also kept in memory for `parse`.
 */
import type { ComponentUser, ServerHost } from "@audit/component-sdk/server"
import { DOTCOM, isHostName } from "./client.ts"

const lines = (value: unknown) =>
  String(value ?? "")
    .split(/[\s,]+/)
    .map((line) => line.trim().toLowerCase())
    .filter((line) => line !== "")

export class Policy {
  /** github.com and the Enterprise hosts, for `parse`. */
  hosts: ReadonlySet<string> = new Set([DOTCOM])

  constructor(private readonly host: ServerHost) {}

  async load(): Promise<void> {
    const configured = lines(await this.host.settings.workspace.get("enterprise_hosts")).filter(
      isHostName,
    )
    this.hosts = new Set([DOTCOM, ...configured])
  }

  async ownerAllowed(login: string): Promise<boolean> {
    const allowed = lines(await this.host.settings.workspace.get("allowed_owners"))
    return allowed.length === 0 || allowed.includes(login.toLowerCase())
  }

  async mayConnect(user: ComponentUser): Promise<boolean> {
    const policy = await this.host.settings.workspace.get<string>("connect_policy")
    if (policy === "everyone") return true
    if (policy === "admins") return user.role === "owner" || user.role === "admin"
    return user.role !== "guest"
  }
}
