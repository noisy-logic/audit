import "../../test/dom.ts"
import { afterEach, expect, test } from "bun:test"
import { cleanup, render, within } from "@testing-library/react"
const { TextField } = await import("./form.tsx")

afterEach(cleanup)

test("a field error marks the input invalid and is read with it, next to the hint", () => {
  render(
    <TextField
      name="email"
      label="Email"
      hint="Your work address."
      error="Enter an email address."
      aria-describedby="extra"
    />,
  )
  const input = within(document.body).getByLabelText("Email")
  expect(input.getAttribute("aria-invalid")).toBe("true")
  expect(input.getAttribute("aria-describedby")).toBe("email-error email-hint extra")
  expect(document.getElementById("email-error")?.textContent).toBe("Enter an email address.")
})
