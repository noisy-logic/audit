import "../../../../apps/web/test/dom.ts"
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { cleanup, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import type { Discovery } from "../../src/web/types.ts"
import {
  account,
  type FakeHost,
  installHost,
  json,
  LIMITS,
  refusal,
  renderPage,
} from "./harness.tsx"

// Kit parts use Lingui macros: loaded after dom.ts registers their stand-in.
const { AccountsPage } = await import("../../src/web/accounts.tsx")

let fake: FakeHost

beforeEach(() => {
  fake = installHost()
})
afterEach(cleanup)

const page = () => within(document.body)

const found = (
  overrides: Partial<Discovery["settings"]>,
  source: Discovery["source"] = "preset",
): Discovery => ({
  source,
  settings: {
    id: "fastmail",
    name: "Fastmail",
    imap: { host: "imap.fastmail.com", port: 993 },
    smtp: { host: "smtp.fastmail.com", port: 465 },
    sentCopy: "append",
    passwords: "password",
    ...overrides,
  },
})

const firstRun = (discovery: Discovery | null) => {
  let accounts: ReadonlyArray<ReturnType<typeof account>> = []
  fake
    .on("GET", "/accounts", () => json({ accounts, limits: LIMITS }))
    .on("GET", "/discovery", () => json({ result: discovery }))
  return { connect: () => (accounts = [account()]) }
}

const fill = async (email: string, password: string) => {
  await userEvent.type(page().getByLabelText("Email address"), email)
  await userEvent.type(page().getByLabelText(/password/i), password)
}

describe("the accounts page", () => {
  test("welcomes a first visit and connects with settings found from the address", async () => {
    const server = firstRun(found({}))
    fake.on("POST", "/accounts", () => {
      server.connect()
      return json({ account: account() }, 201)
    })
    renderPage(<AccountsPage />)
    expect(await page().findByText("Connect your mailbox")).toBeDefined()
    // One first-run block: the form card says what Mail does.
    expect(page().queryByText("Connect an account")).toBeNull()
    await fill("ana@fastmail.com", "secret")
    expect(await page().findByText("Settings for Fastmail found")).toBeDefined()
    await userEvent.click(page().getByRole("button", { name: "Connect" }))
    await waitFor(() => expect(fake.navigations).toEqual(["/"]))
    expect(fake.callsTo("POST", "/accounts")[0]?.body).toEqual({
      email: "ana@fastmail.com",
      password: "secret",
      displayName: "Ana Souza",
    })
    expect(fake.toasts[0]?.message).toBe("ana@example.com is connected. Your mail is on its way.")
  })

  test("shows servers found through DNS before the password goes to them", async () => {
    const srv = found(
      {
        id: "custom",
        name: "example.org",
        imap: { host: "mail.example.org", port: 993 },
        smtp: { host: "mail.example.org", port: 465 },
      },
      "srv",
    )
    firstRun(srv)
    let posts = 0
    fake.on("POST", "/accounts", () =>
      ++posts === 1
        ? refusal(422, "confirm_settings", "Check the servers")
        : json({ account: account() }, 201),
    )
    renderPage(<AccountsPage />)
    await page().findByText("Connect your mailbox")
    await fill("ana@example.org", "secret")
    await page().findByText("Servers found for your domain")
    await userEvent.click(page().getByRole("button", { name: "Connect" }))
    expect(await page().findByText("Check these servers")).toBeDefined()
    expect(page().getAllByText("mail.example.org:993")).toHaveLength(1)
    await userEvent.click(page().getByRole("button", { name: "Use these servers" }))
    await waitFor(() => expect(fake.callsTo("POST", "/accounts")).toHaveLength(2))
    expect(fake.callsTo("POST", "/accounts")[1]?.body).toMatchObject({
      imap: { host: "mail.example.org", port: 993 },
      smtp: { host: "mail.example.org", port: 465 },
    })
  })

  test("moves focus to the server fields the button asked for, each named apart", async () => {
    firstRun(found({}))
    renderPage(<AccountsPage />)
    await page().findByText("Connect your mailbox")
    await fill("ana@fastmail.com", "secret")
    await page().findByText("Settings for Fastmail found")
    await userEvent.click(page().getByRole("button", { name: "Enter servers myself" }))
    expect(document.activeElement).toBe(page().getByLabelText("User name"))
    expect(page().getByLabelText("Incoming port")).not.toBe(page().getByLabelText("Outgoing port"))
  })

  test("moves focus to the servers when the ones found are to be changed", async () => {
    firstRun(found({ id: "custom", name: "example.org" }, "srv"))
    fake.on("POST", "/accounts", () => refusal(422, "confirm_settings", "Check the servers"))
    renderPage(<AccountsPage />)
    await page().findByText("Connect your mailbox")
    await fill("ana@example.org", "secret")
    await page().findByText("Servers found for your domain")
    await userEvent.click(page().getByRole("button", { name: "Connect" }))
    await userEvent.click(await page().findByRole("button", { name: "Change them" }))
    expect(document.activeElement).toBe(page().getByLabelText("User name"))
  })

  test("explains a refused password at a provider that needs an app password", async () => {
    firstRun(found({ id: "gmail", name: "Gmail", passwords: "app-password" }))
    fake.on("POST", "/accounts", () => refusal(422, "imap_auth_failed", "Invalid credentials"))
    renderPage(<AccountsPage />)
    await page().findByText("Connect your mailbox")
    await fill("ana@gmail.com", "account-password")
    expect(await page().findByText("Gmail needs an app password")).toBeDefined()
    expect(
      page().getByRole("link", { name: "How to create one for Gmail" }).getAttribute("href"),
    ).toBe("https://support.google.com/accounts/answer/185833")
    await userEvent.click(page().getByRole("button", { name: "Connect" }))
    expect(
      await page().findByText(
        "The server refused the password. Gmail needs an app password, not your account password.",
      ),
    ).toBeDefined()
  })

  test("says that Microsoft accounts cannot be connected, and does not try", async () => {
    firstRun(
      found({ id: "microsoft", name: "Outlook.com and Microsoft 365", passwords: "oauth-only" }),
    )
    renderPage(<AccountsPage />)
    await page().findByText("Connect your mailbox")
    await userEvent.type(page().getByLabelText("Email address"), "ana@outlook.com")
    expect(
      await page().findByText("Outlook.com and Microsoft 365 cannot be connected yet"),
    ).toBeDefined()
    expect(page().getByRole("button", { name: "Connect" }).hasAttribute("disabled")).toBe(true)
    expect(fake.callsTo("POST", "/accounts")).toHaveLength(0)
  })

  test("asks for the servers when nothing is known about the address", async () => {
    firstRun(null)
    fake.on("POST", "/accounts", () => refusal(422, "imap_unreachable", "timeout"))
    renderPage(<AccountsPage />)
    await page().findByText("Connect your mailbox")
    await fill("ana@small.example", "secret")
    expect(await page().findByText("No settings known for small.example")).toBeDefined()
    await userEvent.type(page().getByLabelText("Incoming (IMAP) server"), "imap.small.example")
    await userEvent.type(page().getByLabelText("Outgoing (SMTP) server"), "smtp.small.example")
    await userEvent.click(page().getByRole("button", { name: "Connect" }))
    expect(
      await page().findByText(
        "imap.small.example cannot be reached. Check the server name and port, or try again later.",
      ),
    ).toBeDefined()
  })

  test("explains an account whose password was refused, and removes it after explaining what that does", async () => {
    let accounts = [account({ state: "auth_failed", lastError: "AUTHENTICATIONFAILED" })]
    fake
      .on("GET", "/accounts", () => json({ accounts, limits: LIMITS }))
      .on("DELETE", `/accounts/${account().id}`, () => {
        accounts = []
        return new Response(null, { status: 204 })
      })
    renderPage(<AccountsPage />)
    expect(await page().findByText("The server refused the password.")).toBeDefined()
    expect(page().getByText("The server said: AUTHENTICATIONFAILED")).toBeDefined()
    await userEvent.click(page().getByRole("button", { name: "Remove account" }))
    const dialog = await page().findByRole("alertdialog")
    expect(within(dialog).getByText(/Your mailbox at your provider is not touched/)).toBeDefined()
    await userEvent.click(within(dialog).getByRole("button", { name: "Remove account" }))
    await waitFor(() => expect(fake.callsTo("DELETE", `/accounts/${account().id}`)).toHaveLength(1))
  })

  test("needs the password again to change a server", async () => {
    fake.on("GET", "/accounts", () => json({ accounts: [account()], limits: LIMITS }))
    renderPage(<AccountsPage />)
    await userEvent.click(await page().findByRole("button", { name: "Change servers or password" }))
    const imap = page().getByLabelText("Incoming (IMAP) server")
    await userEvent.clear(imap)
    await userEvent.type(imap, "imap.other.example")
    await userEvent.click(page().getByRole("button", { name: "Save" }))
    expect(await page().findAllByText("Enter the password to use other servers.")).not.toHaveLength(
      0,
    )
    expect(fake.callsTo("PATCH", `/accounts/${account().id}`)).toHaveLength(0)
  })
})
