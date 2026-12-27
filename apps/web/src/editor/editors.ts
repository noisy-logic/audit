/**
 * The three editors in one chunk, loaded together by `index.ts`: they share almost all their code,
 * so one download serves a description, a comment, a message and a doc.
 */
export { CollabEditor } from "./collab-editor.tsx"
export { Composer } from "./composer.tsx"
export { RichTextEditor } from "./rich-text-editor.tsx"
