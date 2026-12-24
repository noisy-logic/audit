import "../../test/dom.ts"
import { afterEach, describe, expect, mock, test } from "bun:test"
import { cleanup, render, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
// Loaded after dom.ts registers the Lingui macro mock.
const { ErrorMessage } = await import("./feedback.tsx")

afterEach(cleanup)

const page = () => within(document.body)

describe("ErrorMessage", () => {
  test("offers a retry for a failed load and calls it", async () => {
    const retry = mock(() => {})
    render(
      <ErrorMessage
        error={{ _tag: "HttpClientError", reason: { _tag: "TransportError" } }}
        onRetry={retry}
      />,
    )
    expect(page().getByRole("alert").textContent).toContain("Cannot reach the server")
    await userEvent.click(page().getByRole("button", { name: "Try again" }))
    expect(retry).toHaveBeenCalledTimes(1)
  })

  test("explains a permission error instead of offering a retry that cannot help", () => {
    render(<ErrorMessage error={{ _tag: "Forbidden" }} onRetry={() => {}} />)
    expect(page().getByRole("alert").textContent).toContain("No access")
    expect(page().queryByRole("button")).toBeNull()
  })
})
