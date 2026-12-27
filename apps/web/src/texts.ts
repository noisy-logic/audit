import { t } from "@lingui/core/macro"

/**
 * The texts of the page shown while the interface is rebuilt, by the `data-text` key of the element
 * in `index.html` that holds the English. A test keeps the two the same.
 */
export const pageTexts = (): Readonly<Record<string, string>> => ({
  title: t`This interface is being rebuilt`,
  replaced: t`The web interface of this audit server is being replaced by a new one. Until it is ready, this page is all the server shows in a browser.`,
  api: t`Your data stays as it is, and the API keeps working for scripts and other apps.`,
  openapi: t`API description (OpenAPI)`,
  health: t`Server health`,
})

/** Puts the texts in the reader's language into `root`. */
export const translatePage = (root: ParentNode, texts: Readonly<Record<string, string>>): void => {
  for (const element of root.querySelectorAll<HTMLElement>("[data-text]")) {
    const text = texts[element.dataset["text"] ?? ""]
    if (text !== undefined) element.textContent = text
  }
}
