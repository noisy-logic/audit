---
"@audit/server": major
---

Texts name tasks and project items by the project's address instead of its key:

- `engineering#34` in any text links task 34 of the project `engineering`, as on GitHub, and `#34`
  links the task of the project the text belongs to (a doc, a task, a comment, the project's
  channel). `owner/repo#34`, code and `\#34` stay text. `[[engineering#34|text]]` and
  `![[engineering#34]]` give the task its own text or embed it.
- `[[engineering/Onboarding]]` links the doc or event of that name in the project at any depth;
  `[[engineering/Guides/Onboarding]]` when the short form names two. A doc whose whole title is the
  path still comes first.
- Which task or item a text names is decided when it is saved, for its writer, and stored by id: it
  follows renames (a renamed project's old address still works), means the same for everyone who
  may see the target, and says nothing about projects someone may not see. A ref no visible task
  has stays plain text.
- Inside its own project an item shows short (`#34`, `Onboarding`), elsewhere long.
- Markdown export writes a task as `engineering#34`; a vault puts each project in a folder named by
  its address and links docs by their path in it, which Obsidian reads. Old `ENG-142` keys and
  `[[ENG-142]]` links name nothing: files exported by 2.1 import with their task links as text.
- The `[[`, `@` and `#` pickers ask only the project once its name is typed (`engineering/`,
  `engineering#`); Tab or `/` completes a project's name.
