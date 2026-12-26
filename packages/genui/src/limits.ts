/**
 * Bounds on what a generated block may be. A program is model output, and the model may have read
 * text other people wrote, so every limit here is enforced where the block is read: a program past
 * one is shown as its text version, and the text version itself stops at `MAX_TEXT_CHARS`.
 */

/** Characters in one program, between its fences. */
export const MAX_PROGRAM_CHARS = 24_000

/** Generated blocks rendered in one answer; later ones are shown as text. */
export const MAX_BLOCKS = 6

/** Component calls in one program, counted through references. */
export const MAX_ELEMENTS = 400

/** How deep values may nest in one program (calls, arrays and references together). */
export const MAX_DEPTH = 12

/** Rows a table renders, and columns. */
export const MAX_TABLE_ROWS = 100
export const MAX_TABLE_COLUMNS = 12

/** Points per chart series, series per chart, and slices of a share chart. */
export const MAX_CHART_POINTS = 60
export const MAX_CHART_SERIES = 6
export const MAX_SHARE_SLICES = 12

/** Items in a list, figure group, badge group, button group or form. */
export const MAX_ITEMS = 50

/** Characters a message sent from a generated button may have (the composer's own limit). */
export const MAX_MESSAGE_CHARS = 8000

/** Characters of the text version of one program. */
export const MAX_TEXT_CHARS = 40_000
