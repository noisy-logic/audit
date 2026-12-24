/** A component activated on a test host against local mail servers, with one connected account. */
import type { ComponentUser } from "@audit/component-sdk/server"
import { ImapFlow } from "imapflow"
import { createMailServer } from "../../src/mail.ts"
import type { MailOptions } from "../../src/options.ts"
import { makeTestHost, member, type TestHost } from "./host.ts"
import {
  CERT,
  type ImapServer,
  type MailServers,
  PASSWORD,
  startImap,
  startMailServers,
  USER,
} from "./servers.ts"

export interface Harness {
  readonly host: TestHost
  readonly servers: MailServers
  readonly imap: ImapServer
  readonly alice: ComponentUser
  readonly bob: ComponentUser
  readonly deactivate: () => Promise<void>
  /** Signs in to the test IMAP server directly, as another mail client would. */
  readonly otherClient: () => Promise<ImapFlow>
  readonly json: <T = Record<string, unknown>>(response: Response | Promise<Response>) => Promise<T>
  readonly connectAccount: (
    user?: ComponentUser,
    extra?: Record<string, unknown>,
  ) => Promise<string>
  readonly close: () => Promise<void>
}

export const ACCOUNT_BODY = {
  email: USER,
  password: PASSWORD,
  imap: { host: "imap.mail.test", port: 993 },
  smtp: { host: "smtp.mail.test", port: 465 },
}

/** The JSON of a successful answer; a failed one throws with its body. */
const json = async <T>(response: Response | Promise<Response>): Promise<T> => {
  const answer = await response
  const text = await answer.text()
  if (answer.status >= 400) throw new Error(`HTTP ${answer.status}: ${text}`)
  return (text === "" ? {} : JSON.parse(text)) as T
}

export const startHarness = async (
  options: {
    readonly imap?: Parameters<typeof startImap>[0]
    readonly mail?: MailOptions
  } = {},
): Promise<Harness> => {
  const host = await makeTestHost()
  const imap = await startImap(options.imap)
  const servers = await startMailServers(host, imap)
  const alice = member("alice")
  const bob = member("bob")
  host.users.add(alice)
  host.users.add(bob)
  const component = createMailServer({
    ca: [CERT],
    dial: servers.dial,
    discovery: { mx: async () => [], srv: async () => [] },
    ...options.mail,
    timings: {
      reconnectInitialMs: 50,
      reconnectMaxMs: 200,
      idleDebounceMs: 20,
      undoMs: 300,
      sendRetryMs: 50,
      ...options.mail?.timings,
    },
  })
  const deactivate = (await component.activate(host)) ?? (async () => {})
  return {
    host,
    servers,
    imap,
    alice,
    bob,
    deactivate,
    json,
    otherClient: async () => {
      const client = new ImapFlow({
        host: "127.0.0.1",
        port: imap.port,
        secure: true,
        servername: "imap.mail.test",
        tls: { ca: [CERT] },
        auth: { user: USER, pass: PASSWORD },
        logger: false,
      })
      client.on("error", () => {})
      await client.connect()
      return client
    },
    connectAccount: async (user = alice, extra = {}) => {
      const answer = await json<{ account: { id: string } }>(
        host.call(user, "POST", "/accounts", { body: { ...ACCOUNT_BODY, ...extra } }),
      )
      return answer.account.id
    },
    close: async () => {
      await deactivate()
      await servers.close()
      await host.close()
    },
  }
}
