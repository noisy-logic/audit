import type { Node as ProseMirrorNode } from "@tiptap/pm/model"

export interface TextStats {
  readonly words: number
  readonly characters: number
}

/** Letters, digits and marks: a run of them, with inner apostrophes or hyphens, is one word. */
const WORD = /[\p{L}\p{N}\p{M}]+(?:['’-][\p{L}\p{N}\p{M}]+)*/gu
/** Scripts written without spaces count each character as a word, as Obsidian's word count does. */
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu

/** Words and characters (spaces included, line breaks not) of a text. */
export const textStats = (text: string): TextStats => {
  const ideographs = text.match(CJK)?.length ?? 0
  const words = text.replace(CJK, " ").match(WORD)?.length ?? 0
  return { words: words + ideographs, characters: text.replaceAll("\n", "").length }
}

/** Word and character counts of a ProseMirror document, or of the range `from`–`to` in it. */
export const docStats = (doc: ProseMirrorNode, from = 0, to = doc.content.size): TextStats =>
  textStats(doc.textBetween(from, to, "\n", " "))
