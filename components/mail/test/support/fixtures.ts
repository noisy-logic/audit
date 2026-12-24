/** Messages with parts: an attachment and an inline image referenced by Content-ID. */
import { USER } from "./servers.ts"

export const PDF_BYTES = Buffer.from("%PDF-1.4 quarterly numbers")

export const PNG_BYTES = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010806000000" +
    "1f15c4890000000d49444154789c6300010000050001" +
    "0d0a2db40000000049454e44ae426082",
  "hex",
)

export const withParts = (id = "parts@example.org", subject = "Quarterly report"): string =>
  [
    "From: Bob <bob@example.org>",
    `To: ${USER}`,
    `Subject: ${subject}`,
    `Message-ID: <${id}>`,
    "Date: Mon, 05 Jan 2026 10:00:00 +0000",
    "MIME-Version: 1.0",
    'Content-Type: multipart/mixed; boundary="mixed"',
    "",
    "--mixed",
    'Content-Type: multipart/related; boundary="related"',
    "",
    "--related",
    'Content-Type: multipart/alternative; boundary="alt"',
    "",
    "--alt",
    "Content-Type: text/plain; charset=utf-8",
    "",
    "The numbers are attached. Pineapple.",
    "--alt",
    "Content-Type: text/html; charset=utf-8",
    "",
    '<p>The numbers are attached. <b>Pineapple</b>.</p><img src="cid:logo@example.org" alt="logo"><img src="https://tracker.example/open.gif">',
    "--alt--",
    "--related",
    "Content-Type: image/png",
    "Content-ID: <logo@example.org>",
    "Content-Disposition: inline",
    "Content-Transfer-Encoding: base64",
    "",
    PNG_BYTES.toString("base64"),
    "--related--",
    "--mixed",
    "Content-Type: application/pdf",
    "Content-Disposition: attachment; filename*=UTF-8''Q1%20r%C3%A9port.pdf",
    "Content-Transfer-Encoding: base64",
    "",
    PDF_BYTES.toString("base64"),
    "--mixed--",
  ].join("\r\n")
