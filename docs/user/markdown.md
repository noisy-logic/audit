# Markdown dialect

audit documents are stored as an editor document (ProseMirror JSON, kept live in Yjs). Markdown is a
view of that document: importing Markdown builds the document, exporting writes it back. The dialect
is GFM plus Obsidian syntax, with one audit addition: HTML comments that carry ids.

There are two export modes:

- **Portable** (the default) is plain Markdown that Obsidian, GitHub and other tools read. Links are
  written as `[[Title]]` with the target's current title and heading text, a task as its bare ref
  (`engineering#34`), mentions as `@name`, and block ids only when something links to them. A link to something you cannot see
  keeps the title stored in the doc.
- **Lossless** adds `<!--audit:…-->` comments with every id. Importing lossless output gives back
  exactly the same document, and exporting that document again gives the same bytes.

`GET /api/docs/:docId/export/md?mode=portable|lossless` exports a doc; importing a Markdown file
(**New doc → Import**) reads both modes.

## Syntax

Each row lists the portable form and, where it differs, the lossless form. Every row survives an
export and import unchanged; property tests cover random documents over the whole schema.

| Element            | Editor node or mark                                                                                               | Portable                                                                                                                                          | Lossless                                                                                                                                    |
| ------------------ | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Heading            | `heading` (level 1–6)                                                                                             | `## Title`                                                                                                                                        | same                                                                                                                                        |
| Paragraph          | `paragraph`                                                                                                       | text, blank line between blocks                                                                                                                   | same                                                                                                                                        |
| Empty paragraph    | `paragraph` with no content                                                                                       | `<p></p>`                                                                                                                                         | same                                                                                                                                        |
| Hard line break    | `hardBreak`                                                                                                       | `\` at the end of the line; `<br>` at the end of a paragraph, in headings and in table cells                                                      | same                                                                                                                                        |
| Bold, italic       | `bold`, `italic`                                                                                                  | `**bold**`, `*italic*` (`_italic_` is read too)                                                                                                   | same                                                                                                                                        |
| Strikethrough      | `strike`                                                                                                          | `~~text~~`                                                                                                                                        | same                                                                                                                                        |
| Underline          | `underline`                                                                                                       | `<u>text</u>`                                                                                                                                     | same                                                                                                                                        |
| Highlight          | `highlight`                                                                                                       | `==text==`                                                                                                                                        | same                                                                                                                                        |
| Inline code        | `code`                                                                                                            | `` `code` `` (longer fences when the code holds backticks)                                                                                        | same                                                                                                                                        |
| Link               | `link`                                                                                                            | `[text](https://…)`, `[text](</path with spaces>)`                                                                                                | same                                                                                                                                        |
| Autolink           | `link` whose text is its URL                                                                                      | `<https://…>`; bare `https://…` is read as a link                                                                                                 | same                                                                                                                                        |
| Bullet list        | `bulletList` / `listItem`                                                                                         | `- item`, nested items indented 2 spaces                                                                                                          | same                                                                                                                                        |
| Ordered list       | `orderedList` (`start`)                                                                                           | `1. item`, nested items indented by the marker width (3 for `1. `)                                                                                | same                                                                                                                                        |
| Task list          | `taskList` / `taskItem` (`checked`)                                                                               | `- [ ] open`, `- [x] done`                                                                                                                        | same                                                                                                                                        |
| Quote              | `blockquote`                                                                                                      | `> text`                                                                                                                                          | same                                                                                                                                        |
| Callout            | `callout` (`type`, `title`, `foldable`, `folded`)                                                                 | `> [!type] Title`; `> [!type]+ Title` foldable and open; `> [!type]- Title` folded                                                                | same                                                                                                                                        |
| Table              | `table` (column `align`)                                                                                          | GFM table, `:---`, `:---:`, `---:` for alignment                                                                                                  | GFM table; merged cells, widths, several paragraphs in a cell or a table without a header row add `<!--audit:table:{…}-->` before the table |
| Code block         | `codeBlock` (`language`)                                                                                          | fenced, ` ```ts `; ` ```mermaid ` for diagrams                                                                                                    | same                                                                                                                                        |
| Divider            | `horizontalRule`                                                                                                  | `---` (`***` when it is the first block, so it is not read as front matter)                                                                       | same                                                                                                                                        |
| Footnote reference | `footnoteRef` (`id`)                                                                                              | `[^id]`                                                                                                                                           | same                                                                                                                                        |
| Footnotes          | `footnotes` → `footnote` (`id`)                                                                                   | `[^id]: text` at the end; more blocks indented 4 spaces                                                                                           | same                                                                                                                                        |
| Inline math        | `mathInline` (`latex`)                                                                                            | `$x^2$`                                                                                                                                           | same                                                                                                                                        |
| Display math       | `mathBlock` (`latex`)                                                                                             | `$$` lines around the TeX; `$$x$$` on one line is read too                                                                                        | same                                                                                                                                        |
| Wikilink           | `wikilink`                                                                                                        | `[[Title]]`, `[[Title\|alias]]`, `[[Title#Heading]]`, `[[Title#^block-id]]`, `[[#Heading]]`, `[[#^block-id]]`, `[[project/Title]]`, `[[project#34 | text]]`, `[[@person]]`, `[[~channel]]`                                                                                                      | the same text followed by `<!--audit:type:id#anchor-->` |
| Embed              | `embed`                                                                                                           | `![[Title]]`, `![[Title#Heading]]`, `![[Title#^block-id]]`, `![[file.png]]` on their own line                                                     | followed by `<!--audit:type:id#anchor-->`                                                                                                   |
| Tag                | `tag` (`path`)                                                                                                    | `#tag`, `#area/sub-tag`                                                                                                                           | same                                                                                                                                        |
| Task ref           | `wikilink` to a task                                                                                              | `engineering#34` in running text (`#34` is read inside a project, never written)                                                                  | `engineering#34<!--audit:task:<id>-->`                                                                                                      |
| Mention            | `mention`                                                                                                         | `@name` (read back as text); a task's mention as its ref, `engineering#34`                                                                        | `[@name](audit:user/<id>)`                                                                                                                  |
| Task embed         | `taskEmbed`                                                                                                       | `[task:<id>]` on its own line                                                                                                                     | same                                                                                                                                        |
| Image              | `image` (stored files only)                                                                                       | `![alt](/files/<id> "title")`, `![alt\|300](…)` or `![alt\|300x200](…)` for the size                                                              | same                                                                                                                                        |
| Attachment         | `fileAttachment`                                                                                                  | `[name](/files/<id>)` on its own line                                                                                                             | followed by `<!--audit:file:<size>-->`                                                                                                      |
| Block id           | `id` on headings, paragraphs, quotes, list and task items, callouts, code blocks, tables, display math and embeds | `^id` at the end of the block, only for ids passed as linked                                                                                      | always written                                                                                                                              |

### Wikilinks

A wikilink stores the target's type and id, an optional anchor and alias, and the target's last
known title. The visible text is the title (or the alias in the editor), so a renamed doc never
breaks a link.

- `[[Title]]` links to a doc; `[[Title#Heading]]` to a heading; `[[Title#^id]]` to a block.
- `[[#Heading]]` and `[[#^id]]` link to a heading or block in the same doc, as in Obsidian. On
  import, save and approved AI edits they become links to the doc they sit in, with a heading's text
  replaced by its id when the heading has one. Portable export writes links into the exported doc
  this way.
- `[[@name]]` links to a person, `[[~name]]` to a channel, and a title with a file extension
  (`[[report.pdf]]`) to a file. A doc title starting with `@` or `~` is written with a backslash
  before it.
- A folder is written with a `/` after its name, `[[Guides/]]`, and a project the same way,
  `[[engineering/]]`: Obsidian links no folder, and this form keeps a folder link a folder link
  through a vault export and import. A doc title that ends in `/` is written with a backslash
  before it.
- Imported without the lossless comment, a wikilink is unresolved: it has no target id, and the
  anchor holds the heading text until links are resolved.
- The lossless comment is `<!--audit:` type `:` id `#` anchor `-->`. The id is empty for an
  unresolved link, and the anchor is URI-encoded and present only when the link has one. When the
  comment is present it decides the type, id and anchor; the visible text gives the title and alias.

### Projects and tasks

A project is named by its address, its slug (`engineering` for a project called Engineering). A
task is named as on GitHub, everything else in a project by a path:

| Written                                                       | Means                                                                                                                    |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `engineering#34`                                              | task 34 of the project `engineering`, anywhere                                                                           |
| `#34`                                                         | task 34 of the project the text belongs to (a doc, task, comment or the project's channel); plain text outside a project |
| `[[engineering#34\|text]]`, `![[engineering#34]]`             | the same task with its own text, and embedded                                                                            |
| `[[engineering/Onboarding]]`                                  | the doc, folder, file or event called Onboarding in the project, at any depth                                            |
| `[[engineering/Guides/Onboarding]]`                           | the same with its folders, needed when the short form names two                                                          |
| `[[engineering/Guides/]]`, `[[Guides/]]`                      | only a folder                                                                                                            |
| `[[engineering/budget.xlsx]]`, `![[engineering/diagram.png]]` | a file, linked and embedded                                                                                              |
| `[[engineering]]`, `[[engineering/]]`                         | the project itself (`[[engineering]]` only when no doc, as below, has that name)                                         |
| `[[Onboarding]]`                                              | a doc of that title: in the same folder first, then in the same project, then anywhere you can see                       |

- In running text a ref follows a space, the start of a line, an opening bracket or quote, and no
  letter, digit, `_`, `-`, `/` or `#` comes right after its number. `owner/repo#34` is GitHub's and
  stays text, as does a ref in code (`` `#343434` ``) or written `\#34`. `#` with digits only is
  never a tag.
- Which task a ref names is decided once, when the text is saved, for the person who wrote it, and
  stored by id: it then means the same for everyone who may see the task, follows renames, and
  shows nothing of a task someone may not see. A ref no task you can see has is kept as plain text,
  so `#343434` is a task only where task 343434 exists.
- `[[engineering#34]]` is a task when `engineering` is a project you can see (by its current slug,
  or the one it had before a rename), whatever doc is called `engineering`; otherwise it is the
  heading `34` of the doc `engineering`, as in Obsidian.
- `[[a/b]]` is first a doc whose whole title is `a/b`, then `b` in the project `a`, then `b` in a
  folder `a`, as Obsidian reads a path.

When several kinds of things share a name, the first kind that has one wins, in this order, so a
link means what Obsidian makes of the same text:

| The name, as written                                   | Looked for as, in order                                                         |
| ------------------------------------------------------ | ------------------------------------------------------------------------------- |
| with a file extension other than `.md` (`budget.xlsx`) | file, doc, folder, event or component item                                      |
| any other name (`Guides`, `engineering`)               | doc (by title or alias), project (by its slug), folder, event or component item |
| ending in `/` (`Guides/`, `engineering/`)              | project (by its slug), folder                                                   |

- Obsidian links notes and attachments, never folders: a doc comes before a folder of the same name
  and an attachment before a note, as in Obsidian.
- After `engineering/` each kind is looked for in that project first, at any depth, then as
  Obsidian reads the whole text as a path. Before the kinds, a doc whose whole title is the text
  comes first.
- Within one kind the closest wins (the same folder, then the same project, then the shortest
  path; inside a named project two are never closer than each other). Two as close leave the link
  unresolved, and no later kind is tried: on import the report lists it as ambiguous, and opening
  the link says that several things have the name and asks for a longer one.
- A file sits where the doc it is attached to sits.
- An event, or an item of a component's type, answers to its name only when its component says so:
  a component registers its type with `named` and `namedByTitle` (the calendar does for events), and
  its items then come last, in the order the components started. Two items of one type with the
  name are ambiguous.
- Only what you can see answers. A folder or file you cannot see, or one in a project you cannot
  see, is never matched, so a link names nothing hidden and says nothing about it.
- Backlinks and the graph count folders and files like any linked item, and backlinks a project
  too. A link stores the target's id, so renaming or moving a folder, a file's doc or a project
  keeps it working, and a deleted one shows as deleted until it is restored.
- Projects you may not see answer as if they did not exist.
- Inside its own project an item is shown short (`#34`, `Onboarding`), elsewhere long
  (`engineering#34`, `engineering/Onboarding`).
- Markdown export writes a task without its own text as `engineering#34`, never `#34`: a file has
  to stand on its own. In a vault export each project is a folder named by its slug and a doc link
  is the doc's path in the vault, which Obsidian and the import both read.
- Task links in files exported by audit 2.1 (`[[ENG-142]]`) name no task any more: they import as
  text, or as a link to a note of that name.

### Block ids

Block ids are letters, digits and `-` (as in Obsidian), at most 64 characters. The doc editor gives
every heading and block a six-character id (`a1b2c3`) when it is created; a doc written before ids
existed gets them on its next edit. A split, pasted or duplicated block whose id is already taken
gets a new one, and ids never change after that, so heading and block links keep working when the
text changes.

- Headings and paragraphs end with ` ^id`. A list or task item's id ends its first line.
- In lossless mode, the id of an item's first paragraph (rare; the item's own id is the usual
  one) is written as `<!--audit:^id-->` before the item's ` ^id`.
- Quotes, callouts, code blocks, tables and display math take `^id` on its own line after the
  block, separated by a blank line.
- Embeds end with ` ^id` on the same line.

### Callouts

The type is kept as written, lowercased. Obsidian's types are `note`, `abstract`, `info`, `todo`,
`tip`, `success`, `question`, `warning`, `failure`, `danger`, `bug`, `example` and `quote`. Aliases
(`summary`, `tldr`, `hint`, `important`, `check`, `done`, `help`, `faq`, `caution`, `attention`,
`fail`, `missing`, `error`, `cite`) look like their type, and unknown types look like `note`. The
title is plain text, and an empty title means the default one.

### Tables

In lossless mode a table GFM cannot express (merged cells, widths, several paragraphs in a cell, no
header row, ids on its cells) is written as `<!--audit:table:{…}-->` followed by the GFM table. When
the GFM table no longer reads as the comment's table (someone edited it), the GFM table wins. With
the same columns and no merged cells, rows left alone keep everything the comment holds, and an
edited cell keeps its type, width, alignment and paragraph id; a column whose alignment changed
takes the new one. Otherwise only the table's id is kept.

## Escaping

Export escapes a character with a backslash wherever it would otherwise become syntax, and import
removes the escape. Each rule applies to text only, never to code.

| Character                   | Escaped when                                                                         |
| --------------------------- | ------------------------------------------------------------------------------------ |
| `\` `` ` `` `*` `[` `]` `$` | always                                                                               |
| `_`                         | unless between two letters or digits (`snake_case` stays as it is)                   |
| `~` `=`                     | next to the same character (`~~`, `==` would be strike or highlight)                 |
| `<`                         | before a letter, `/`, `!` or `?`                                                     |
| `!`                         | before `[`                                                                           |
| `#`                         | before a letter, digit, `_`, `-` or `/` (so it is not a tag)                         |
| `^`                         | at the start of a word, or after `[`                                                 |
| `&`                         | before `#` or a letter (so it is not a character reference)                          |
| `:`                         | before `/` (so `https://` in text stays text)                                        |
| `>` `+` `-` `\|`            | at the start of a line                                                               |
| `#`                         | at the start of a line before a space, and in a trailing run at the end of a heading |
| `1.` `1)`                   | the `.` or `)` after a number at the start of a line                                 |

Other rules:

- Spaces and tabs at the start or end of a line, or just inside emphasis delimiters, are written as
  character references (`&#32;`, `&#9;`). Line breaks inside text are written as `&#10;`.
- An empty comment, `<!---->`, separates syntax that would otherwise join. Examples are a tag right
  after a word (`word<!---->#tag`), a digit right after inline math, emphasis that would not open or
  close under CommonMark's flanking rules, and a line that would start a code fence.
- In table cells, every `|` is written as `\|`, including the one in `[[Title\|alias]]`.

Import also reads the numeric character references `&#NN;` and `&#xHH;`, the named references
`&amp;`, `&lt;`, `&gt;`, `&quot;`, `&apos;` and `&nbsp;`, CommonMark soft line breaks (read as a
space), and two trailing spaces as a hard break. Other HTML comments are dropped.

## Front matter

A YAML block between `---` lines at the start of a file holds the doc's properties, not its body.
Export writes the doc's aliases, its `tags` property and its other typed properties there, and
import reads them back. The `parseFrontMatter` and `writeFrontMatter` helpers in
`@audit/editor/frontmatter` read and write the flat subset Obsidian uses:

| Key                 | Value                                                                                     |
| ------------------- | ----------------------------------------------------------------------------------------- |
| `aliases` (`alias`) | list of other names for the doc                                                           |
| `tags` (`tag`)      | list of tag paths, without `#`: the doc's `tags` property, which tags the doc             |
| any other key       | a typed property: text, number, `true`/`false`, a date as `YYYY-MM-DD`, a list, or a link |
| `audit.*`           | audit's own keys, written in lossless mode only (`audit.text`)                            |

Import infers each property's type from its value: `true`/`false` is a checkbox, a number a
number, `YYYY-MM-DD` a date, `"[[Title]]"` a link, a list a list, other text text. A link property
resolves to the doc with that title or alias the importer can see (nearest folder first); lossless
export adds `<!--audit:link:<id>-->` after the title, and import keeps that id when the importer
may read it. Lossless export also lists in `audit.text` the text properties that would otherwise
read back as a date or a link, so they stay text.

Nothing is dropped silently. The import answers with an issue for each value it could not carry
over: a property name that is not one (letters, digits, spaces, `_` and `-`, at most 64), an
invalid value (text over 2,000 characters, a list over 50 items or with an item over 200), an
empty value, more than 50 properties, an alias that is no valid title or repeats another, more
than 20 aliases, a tag that is no tag path, and a link property that names nothing the importer
can see (kept as text). An alias equal to the title is simply left out.

Lists can be written as block lists (`- item` lines) or flow lists (`[a, b]`). Nested maps and
multi-line strings are skipped. Values are quoted only when YAML would otherwise read them as
something else.

## Obsidian compatibility

A vault written in Obsidian imports, and a portable export opens in Obsidian, with these kept item
by item (tests: `packages/application/test/vault-obsidian.test.ts` and `vault.test.ts`):

- folders, empty ones too, and attachments of any kind (written back under `attachments/`);
- notes with names holding spaces, accents, `&`, `—` and brackets; two notes of the same name in
  different folders, told apart by their path (`[[Projects/Index]]`);
- links to notes, headings and blocks, with or without an alias (`[[Note|text]]`); a link naming a
  note by one of its aliases (`[[Roadmap]]`) keeps that text;
- embeds of a note, a heading (`![[Note#Heading]]`), a block (`![[Note#^id]]`), a picture with its
  size (`![[picture.png|300]]`, written back as `![|300](attachments/picture.png)`) and other files;
- block ids (`^id`), callouts with their type, title and folding, footnotes, task lists, math,
  highlights, tables and code;
- tags in the text and in front matter, nested ones too (`#area/eng/web`);
- front matter: `aliases`, `tags` and properties of the types text, number, checkbox, date, list and
  link; other keys such as `cssclasses` are kept as lists or text;
- daily notes, named by their date (`Daily notes/2027-01-04.md`), and templates, whose placeholders
  (`{{date}}`) stay as written.

What is not kept:

- Obsidian's settings (`.obsidian/`) are skipped and reported.
- A date and time property (`2027-01-31T10:30`) becomes text; its value is unchanged.
- The order of properties in front matter is not kept.
- Characters Obsidian and file systems refuse in a name (`\ / : * ? " < > |` and `# ^ [ ]`) are
  written as `-` in a portable export, so the name comes back changed; a lossless export keeps it in
  `audit.title`.
- Links are written with the note's path and an alias holding the title (`[[Notes/Ana|Ana]]`), which
  Obsidian reads the same way but writes shorter.
- People, chat messages, tasks' own fields and events are not notes: a person is written as `@Name`
  and a message as its words, which come back as text from a portable file.
- Canvas, Bases, plugins' own syntax (Dataview queries and the like) and comments (`%%…%%`) are not
  part of the dialect.

## Limits

- Imported Markdown can be at most as long as a stored document (1 MiB of text).
- Quotes, callouts, list items and footnotes nest at most 16 levels. Deeper markers stay text.
- Import takes time linear in the input.
- Marks on wikilinks, tags, math and mentions are not stored, so they are not written either.
- An ordered list's numbering style (`a.`, `i.`) is not part of the dialect.

## For developers

The dialect lives in `packages/editor` and is shared by the server and the web app.

| Module                      | Export                                                                                                                               | Purpose                                                                                                                                                                                                                                                                                                                                     |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@audit/editor/markdown`    | `markdownToJson(md, { keepFrontMatter? })`                                                                                           | Markdown to editor JSON. Front matter is skipped unless `keepFrontMatter` is set.                                                                                                                                                                                                                                                           |
|                             | `jsonToMarkdown(doc, { mode?, resolveTitle?, resolveAnchor?, blockIds?, docId? })`                                                   | Editor JSON to Markdown. `mode` is `"portable"` (default) or `"lossless"`. `resolveTitle({ targetType, targetId })` and `resolveAnchor({ targetType, targetId, anchor })` supply current titles and heading text for portable output, `blockIds` lists the ids portable output writes, and links to `docId` are written as same-note links. |
|                             | `MAX_NESTING`, and the types `MarkdownMode`, `MarkdownImportOptions`, `MarkdownExportOptions`, `LinkTarget`                          | Nesting cap and option types.                                                                                                                                                                                                                                                                                                               |
| `@audit/editor/frontmatter` | `parseFrontMatter(md)` → `{ data, body }`, `writeFrontMatter(data, body)`, `FrontMatterValue`                                        | The YAML front matter subset.                                                                                                                                                                                                                                                                                                               |
| `@audit/editor/links`       | `extractLinks(doc)`, `extractAnchors(doc)`, `mapLinks(doc, change)`, `linkTargetOf(node)`                                            | The wikilinks and embeds of a doc (the server stores them in `references`, unresolved ones by title) and its headings and blocks with ids (stored in `doc_anchors`).                                                                                                                                                                        |
| `@audit/editor/extensions`  | `extensions`, `Callout`, `Footnotes`, `Footnote`, `FootnoteRef`, `MathInline`, `MathBlock`, `Wikilink`, `Embed`, `Tag`, `BlockId`    | The shared schema. The web app adds node views only.                                                                                                                                                                                                                                                                                        |
|                             | `CALLOUT_TYPES`, `CALLOUT_ALIASES`, `calloutKind(type)`, `WIKILINK_TARGETS`, `BLOCK_ID_TYPES`                                        | Callout kinds, wikilink targets and the block types that carry an id.                                                                                                                                                                                                                                                                       |
| `@audit/editor/sanitize`    | `sanitizeRichDoc`, `isValidRichDoc`, `isSafeHref(href)`, `isTagPath(path)`, `BLOCK_ID`, `FOOTNOTE_ID`, `TAG_PATH`, `RICH_DOC_LIMITS` | Server-side validation of every node, mark and attribute.                                                                                                                                                                                                                                                                                   |
