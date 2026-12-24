# Third-party agent files

Skills and agents in this folder are copied from the commits below, after reading them. To update one,
read the upstream diff first, copy the files, and change the commit here. Each skill folder carries its
licence file where upstream ships one.

| Files                                                                                                                                | Source                                                                               | Commit         | Licence    |
| ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ | -------------- | ---------- |
| `skills/impeccable`, `agents/impeccable-*`                                                                                           | [pbakaus/impeccable](https://github.com/pbakaus/impeccable)                          | `a6ee310ec2cd` | Apache-2.0 |
| `skills/ui-ux-pro-max`                                                                                                               | [ui-ux-pro-max-skill](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill)       | `96cb39333488` | MIT        |
| `skills/frontend-design`                                                                                                             | [anthropics/skills](https://github.com/anthropics/skills)                            | `719bc4d77075` | Apache-2.0 |
| `skills/wcag-audit-patterns`, `skills/responsive-design`                                                                             | [wshobson/agents](https://github.com/wshobson/agents)                                | `dcc9d9131f70` | MIT        |
| `skills/accessibility`, `best-practices`, `core-web-vitals`, `performance`, `seo`, `web-quality-audit`                               | [web-quality-skills](https://github.com/addyosmani/web-quality-skills)               | `afa8da942115` | MIT        |
| `skills/web-design-guidelines`                                                                                                       | [vercel-labs/agent-skills](https://github.com/vercel-labs/agent-skills)              | `18e8440f8e9e` | MIT        |
| The other skills (motion and interaction)                                                                                            | [emilkowalski/skills](https://github.com/emilkowalski/skills)                        | `82d613b20ae1` | MIT        |
| `agents/design-review.md`                                                                                                            | [claude-code-workflows](https://github.com/OneRedOak/claude-code-workflows)          | `29a34c725313` | MIT        |
| `agents/accessibility-tester.md`, `performance-engineer.md`, `qa-expert.md`, `ui-designer.md`                                        | [VoltAgent](https://github.com/VoltAgent/awesome-claude-code-subagents)              | 2026-12        | MIT        |

Local changes: the reviewer agents lost their `Write` and `Edit` tools, because reviewers report and never
edit. `ui-ux-pro-max` is copied without its test suite. Emil Kowalski's `animate-expo` and `write-swift`
are left out: this is a web project.

Impeccable downloads a small engine binary into `~/.impeccable/bin` on first use and checks it against
`skills/impeccable/scripts/engine-checksums.txt`. Its edit hook runs that binary unsandboxed, so it is
opt-in per developer: `.claude/skills/impeccable/scripts/impeccable hooks on` writes the git-ignored
`.claude/settings.local.json`.
