/**
 * The saved-value editor and the chat composer in one chunk, loaded together by `index.ts`: a
 * description, a comment and a message share almost all their code. The live doc's editor is
 * apart (`collab.ts`), with Yjs, which only docs need.
 */
export { Composer } from "./composer.tsx"
export { RichTextEditor } from "./rich-text-editor.tsx"
