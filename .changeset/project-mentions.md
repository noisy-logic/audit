---
"@audit/server": major
---

Texts name tasks and project items by the project's address instead of its key:

- `engineering#34` in any text links task 34 of the project `engineering`, as on GitHub, and `#34`
  links the task of the project the text belongs to (a doc, a task, a comment, the project's
  channel). `owner/repo#34`, code and `\#34` stay text. `[[engineering#34|text]]` and
  `![[engineering#34]]` give the task its own text or embed it.
- `[[engineering/Onboarding]]` links the doc, folder, file or event of that name in the project at
  any depth; `[[engineering/Guides/Onboarding]]` when the short form names two. A doc whose whole
  title is the path still comes first. `[[engineering/budget.xlsx]]` and
  `![[engineering/diagram.png]]` link and embed a file, `[[engineering/Guides/]]` only a folder,
  and `[[engineering]]` (when no doc has that name) or `[[engineering/]]` the project itself. When a
  doc, a folder, a file and an event share a name, a file wins for a name with its extension, then
  a doc, the project, a folder and an event, as Obsidian reads the same text; two equally close
  leave the link unresolved, and opening it asks for a longer name.
- Folders are link targets: backlinks and the graph count them and the files linked, and a vault
  writes a folder's link as `[[Guides/]]`, which comes back as that folder when imported.
- Which task or item a text names is decided when it is saved, for its writer, and stored by id: it
  follows renames (a renamed project's old address still works), means the same for everyone who
  may see the target, and says nothing about projects someone may not see. A ref no visible task
  has stays plain text.
- Inside its own project an item shows short (`#34`, `Onboarding`), elsewhere long.
- Markdown export writes a task as `engineering#34`; a vault puts each project in a folder named by
  its address and links docs by their path in it, which Obsidian reads. Old `ENG-142` keys and
  `[[ENG-142]]` links name nothing: files exported by 2.1 import with their task links as text.
- The `[[`, `@` and `#` pickers ask only the project once its name is typed (`engineering/`,
  `engineering#`); Tab or `/` completes a project's name, Enter in the `[[` picker links the
  project, which then lists its folders and files too.
