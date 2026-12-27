import AxeBuilder from "@axe-core/playwright"
import { expect, test } from "@playwright/test"

// The page the server shows while its interface is rebuilt, and the API behind it.

test("every app address shows the page, which says the interface is being rebuilt", async ({
  page,
}) => {
  for (const path of ["/", "/p/OPS/board", "/docs"]) {
    await page.goto(path)
    await expect(
      page.getByRole("heading", { name: "This interface is being rebuilt", level: 1 }),
    ).toBeVisible()
  }
  const main = page.getByRole("main")
  await expect(main.getByText("the API keeps working")).toBeVisible()
  await expect(main.getByRole("link", { name: "API description (OpenAPI)" })).toHaveAttribute(
    "href",
    "/api/openapi.json",
  )
  const results = await new AxeBuilder({ page }).analyze()
  expect(results.violations).toEqual([])
})

test.describe("in Spanish", () => {
  test.use({ locale: "es-ES" })

  test("the page reads in the browser's language", async ({ page }) => {
    await page.goto("/")
    await expect(page.locator("html")).toHaveAttribute("lang", "es")
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "Esta interfaz se está reconstruyendo",
    )
  })
})

test("the server reports itself healthy and ready", async ({ request }) => {
  expect(await (await request.get("/healthz")).json()).toEqual({ ok: true })
  expect((await request.get("/readyz")).ok()).toBe(true)
})

test("the API answers, and describes itself", async ({ request }) => {
  const setup = await request.get("/api/setup")
  expect(setup.ok()).toBe(true)
  expect(await setup.json()).toMatchObject({ needsSetup: expect.any(Boolean) })
  const description = await request.get("/api/openapi.json")
  expect(description.ok()).toBe(true)
  expect(await description.json()).toMatchObject({ openapi: expect.any(String) })
  // The API refuses what needs a session instead of answering with the page.
  const me = await request.get("/api/me")
  expect(me.status()).toBe(401)
})
