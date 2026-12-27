/**
 * The package's server entry: the GitHub component with the real network. Enterprise hosts on
 * the server's own network are allowed only through the operator's `GITHUB_PRIVATE_HOSTS`.
 */
import { defineComponent } from "@audit/component-sdk/server"
import { createGitHubServer } from "./github.ts"

const privateHosts = (process.env.GITHUB_PRIVATE_HOSTS ?? "")
  .split(/[\s,]+/)
  .map((name) => name.trim().toLowerCase())
  .filter((name) => name !== "")

export default defineComponent(createGitHubServer({ privateHosts }))
