/**
 * Replies and forwards: recipients, subject, quoted text and the threading headers (In-Reply-To
 * names the message answered; References carries its References plus its Message-ID). And the
 * RFC 5322 message itself, built with nodemailer's composer so the same bytes go to SMTP and, with
 * Bcc kept, to the Sent folder.
 */
import MailComposer from "nodemailer/lib/mail-composer"
import type { MailboxInput } from "../http/validate.ts"

export type ComposeMode = "reply" | "reply_all" | "forward"

export interface SourceMessage {
  readonly messageId: string | null
  readonly refs: ReadonlyArray<string>
  readonly subject: string
  readonly fromName: string
  readonly fromAddress: string
  readonly to: ReadonlyArray<MailboxInput>
  readonly cc: ReadonlyArray<MailboxInput>
  readonly replyTo: ReadonlyArray<MailboxInput>
  readonly sentAt: Date | null
  readonly text: string
}

export interface ComposedStart {
  readonly to: ReadonlyArray<MailboxInput>
  readonly cc: ReadonlyArray<MailboxInput>
  readonly subject: string
  readonly text: string
  readonly inReplyTo: string | null
  readonly refs: ReadonlyArray<string>
}

const prefixed = (prefix: "Re" | "Fwd", subject: string): string =>
  new RegExp(`^\\s*${prefix}\\s*:`, "i").test(subject) ? subject : `${prefix}: ${subject}`.trim()

const display = (mailbox: MailboxInput): string =>
  mailbox.name === undefined || mailbox.name === ""
    ? mailbox.address
    : `${mailbox.name} <${mailbox.address}>`

const withoutSelf = (
  list: ReadonlyArray<MailboxInput>,
  self: ReadonlySet<string>,
): Array<MailboxInput> => {
  const seen = new Set(self)
  return list.filter((entry) => {
    const key = entry.address.toLowerCase()
    if (seen.has(key) || entry.address === "") return false
    seen.add(key)
    return true
  })
}

/** The start of a reply, reply-all or forward of `source` from the account `own`. */
export const startFrom = (source: SourceMessage, mode: ComposeMode, own: string): ComposedStart => {
  const from: MailboxInput = { name: source.fromName, address: source.fromAddress }
  const when = source.sentAt?.toUTCString() ?? "an earlier date"
  if (mode === "forward") {
    const header = [
      "---------- Forwarded message ----------",
      `From: ${display(from)}`,
      `Date: ${when}`,
      `Subject: ${source.subject}`,
      `To: ${source.to.map(display).join(", ")}`,
      ...(source.cc.length > 0 ? [`Cc: ${source.cc.map(display).join(", ")}`] : []),
    ].join("\n")
    return {
      to: [],
      cc: [],
      subject: prefixed("Fwd", source.subject),
      text: `\n\n${header}\n\n${source.text}`,
      inReplyTo: null,
      refs: [],
    }
  }
  const self = new Set([own.toLowerCase()])
  const primary = source.replyTo.length > 0 ? source.replyTo : [from]
  // Replying to one's own message answers its recipients instead.
  const answering = primary.every((entry) => self.has(entry.address.toLowerCase()))
    ? source.to
    : primary
  const to = withoutSelf(answering, self)
  const cc =
    mode === "reply_all"
      ? withoutSelf(
          [...source.to, ...source.cc],
          new Set([...self, ...to.map((entry) => entry.address.toLowerCase())]),
        )
      : []
  const quoted = source.text
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join("\n")
  const refs = source.messageId === null ? [...source.refs] : [...source.refs, source.messageId]
  return {
    to,
    cc,
    subject: prefixed("Re", source.subject),
    text: `\n\nOn ${when}, ${display(from)} wrote:\n${quoted}`,
    inReplyTo: source.messageId,
    // Long chains keep the first and the latest references (RFC 5322 section 3.6.4).
    refs: refs.length > 20 ? [refs[0]!, ...refs.slice(-19)] : refs,
  }
}

export interface OutgoingMessage {
  readonly from: MailboxInput
  readonly to: ReadonlyArray<MailboxInput>
  readonly cc: ReadonlyArray<MailboxInput>
  readonly bcc: ReadonlyArray<MailboxInput>
  readonly subject: string
  readonly text: string
  readonly html: string | null
  readonly messageId: string
  readonly inReplyTo: string | null
  readonly refs: ReadonlyArray<string>
  readonly date: Date
  readonly attachments: ReadonlyArray<{
    readonly filename: string
    readonly mimeType: string
    readonly content: Uint8Array
  }>
}

const address = (mailbox: MailboxInput) => ({ name: mailbox.name ?? "", address: mailbox.address })

/** The raw message; `keepBcc` for the copy filed in Sent. */
export const buildRaw = async (message: OutgoingMessage, keepBcc: boolean): Promise<Buffer> => {
  const node = new MailComposer({
    from: address(message.from),
    to: message.to.map(address),
    cc: message.cc.map(address),
    bcc: message.bcc.map(address),
    subject: message.subject,
    text: message.text,
    ...(message.html === null ? {} : { html: message.html }),
    messageId: `<${message.messageId}>`,
    date: message.date,
    ...(message.inReplyTo === null ? {} : { inReplyTo: `<${message.inReplyTo}>` }),
    ...(message.refs.length === 0 ? {} : { references: message.refs.map((ref) => `<${ref}>`) }),
    attachments: message.attachments.map((attachment) => ({
      filename: attachment.filename,
      contentType: attachment.mimeType,
      content: Buffer.from(attachment.content),
    })),
    disableFileAccess: true,
    disableUrlAccess: true,
  }).compile()
  node.keepBcc = keepBcc
  return node.build()
}

/** Every address the message goes to. */
export const envelopeRecipients = (message: OutgoingMessage): Array<string> => [
  ...new Set([...message.to, ...message.cc, ...message.bcc].map((entry) => entry.address)),
]
