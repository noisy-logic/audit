declare module "hoodiecrow-imap" {
  import type { Server } from "node:net"
  import type { Socket } from "node:net"

  interface HoodiecrowMessage {
    uid: number
    flags: Array<string>
    raw: string
  }

  interface HoodiecrowMailbox {
    path: string
    uid: number
    uidvalidity: number
    uidnext: number
    messages: Array<HoodiecrowMessage>
  }

  export interface HoodiecrowServer {
    server: Server
    connections: Set<{ socket: Socket }>
    listen(port: number, host: string, callback: () => void): void
    close(callback?: () => void): void
    getMailbox(path: string): HoodiecrowMailbox
    createMailbox(path: string): void
    deleteMailbox(path: string): void
    appendMessage(
      mailbox: string,
      flags: Array<string>,
      internaldate: string | Date,
      raw: string,
    ): unknown
  }

  function hoodiecrow(options: Record<string, unknown>): HoodiecrowServer
  export default hoodiecrow
}
