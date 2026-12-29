/**
 * The docs workspace, which both docs routes (the space's and a project's) load through this one
 * import. Imported by both route chunks directly, every docs module would count as shared by pages
 * and the build would group it with code other pages load: the sign-in page fetched the explorer.
 * The routes' loaders start the download, so it comes with the doc's data.
 */
import { lazyPage } from "../lib/lazy.ts"

export const loadDocsWorkspace = () => import("./workspace.tsx")

export const DocsWorkspace = lazyPage(() =>
  loadDocsWorkspace().then((module) => ({ default: module.DocsWorkspace })),
)
