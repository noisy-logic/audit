# Interface kit

Components draw their screens with `@audit/kit`, the same SolidJS kit the app is built from, so
their pages look and behave like the rest of Audit.

## Start the gallery

```sh
cd packages/kit
bun run gallery        # http://127.0.0.1:5180
bun run gallery:check  # axe in both themes, 320 px reflow, 44 px touch targets
```

The gallery shows every component in every state, and three composed pages (settings, a table
with filters, an object page) to judge density.

## Rules

- Colours, type steps, radii, elevations, control heights and motion come from
  `packages/kit/src/tokens.css`; repeated looks come from `packages/kit/src/recipes.ts`.
- `bun run lint` refuses values off those scales, a border together with a shadow, colour
  transitions and colour literals outside the token file, in the kit and in every package that
  depends on it.
- Settings use `SettingsSection` and `SettingsRow`: the topic is the card's header, each row has its
  label and help on the left and the control on the right.
- Every menu (dropdown, context menu, row menu, split button) is built from the same `MenuEntry`
  list, so menus cannot drift apart.
- The kit shows a few words of its own (Close, Clear, Showing N of M); pass translations with
  `<KitProvider strings={…}>`.
- Tables: give the object key `kind: "key"` (its own narrow muted column) and let the first other
  column be the title. With `phone="stack"` each row becomes two lines on phones, and wherever
  the table itself is narrower than 640 px (a tablet with the sidebar open): key and title, then
  the other values; mark values that need their header with `phone: "labelled"`.
- Empty states (`EmptyState`) are a glyph, a title and a line with no box around them; inside a
  section, a plain line says it instead.
- The board is built from `Board`, `BoardColumn` (count, limit, add, menu, collapsed, empty),
  `BoardCard` (key, title, tags, due, priority, people, comments, subtasks, parent, selected, dragging)
  and `DropIndicator`.
- Disabled controls show at half opacity; read-only ones keep focus and show the `elevated` fill.
