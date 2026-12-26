---
"@audit/component-github": minor
"@audit/component-sdk": minor
---

Tasks can track GitHub issues and pull requests: a person whose own GitHub account sees an item adds it to a task, and the task moves when the item is closed, merged or reopened, as the project's managers chose (and optionally takes its title and assignees). Moves are made by the GitHub component on that person's behalf and appear so in the task's history; a person's own move wins until the item changes again; tracking pauses with a visible reason when that person loses access and resumes. Items that name a task's key are offered on the task as suggestions. Components can read a board's columns with `host.tasks.columns`.
