import Columns3 from "lucide-solid/icons/columns-3"
import List from "lucide-solid/icons/list"
import CalendarDays from "lucide-solid/icons/calendar-days"
import { createSignal } from "solid-js"
import { Checkbox, RadioGroup, SegmentedControl, Switch } from "../../src/choice.tsx"
import { Combobox, MultiSelect, Select } from "../../src/select.tsx"
import { people, statuses } from "../data.ts"
import { GalleryPage, Specimen, State } from "../specimen.tsx"

const roles = [
  { value: "owner", label: "Owner", description: "Everything, including billing and deletion" },
  { value: "admin", label: "Admin", description: "Members, settings and components" },
  { value: "member", label: "Member", description: "Projects they are added to" },
  { value: "guest", label: "Guest", description: "Only what is shared with them", disabled: true },
]

export const Selection = () => {
  const [status, setStatus] = createSignal("in-progress")
  const [role, setRole] = createSignal("")
  const [assignee, setAssignee] = createSignal<string | undefined>("ana")
  const [labels, setLabels] = createSignal<Array<string>>(["bruno", "chen"])
  const [checks, setChecks] = createSignal({ digest: true, mentions: false })
  const [visibility, setVisibility] = createSignal("workspace")
  const [on, setOn] = createSignal(true)
  const [view, setView] = createSignal("board")
  const [range, setRange] = createSignal("week")
  const options = people.map((person) => ({
    value: person.id,
    label: person.name,
    description: person.email,
  }))
  return (
    <GalleryPage
      title="Selection"
      description="Select, combobox and multi-select share one list look with menus; checked controls use the contrast colour."
    >
      <Specimen title="Select">
        <State label="With value" stack>
          <Select label="Status" options={statuses} value={status()} onChange={setStatus} />
        </State>
        <State label="Placeholder, descriptions" stack>
          <Select
            label="Role"
            options={roles}
            value={role()}
            onChange={setRole}
            placeholder="Choose a role"
            help="Guests are invited per project."
          />
        </State>
        <State label="Invalid" stack>
          <Select
            label="Project"
            options={statuses}
            placeholder="Choose a project"
            error="Pick the project this task belongs to."
          />
        </State>
        <State label="Disabled" stack>
          <Select
            label="Region"
            options={[{ value: "eu", label: "Europe (Frankfurt)" }]}
            value="eu"
            disabled
          />
        </State>
        <State label="Small" stack>
          <Select label="Group by" size="sm" options={statuses} value="todo" />
        </State>
      </Specimen>
      <Specimen
        title="Combobox and multi-select"
        note="Type to filter; Backspace removes the last pill"
      >
        <State label="Combobox" stack>
          <Combobox
            label="Assignee"
            options={options}
            value={assignee()}
            onChange={setAssignee}
            placeholder="Search people"
          />
        </State>
        <State label="Multi-select" stack>
          <MultiSelect
            label="Reviewers"
            options={options}
            value={labels()}
            onChange={setLabels}
            placeholder="Add people"
          />
        </State>
        <State label="Multi-select, empty, invalid" stack>
          <MultiSelect
            label="Owners"
            options={options}
            value={[]}
            onChange={() => {}}
            placeholder="Add people"
            error="A project needs an owner."
          />
        </State>
      </Specimen>
      <Specimen title="Checkbox">
        <State label="States" stack>
          <Checkbox
            label="Daily digest"
            checked={checks().digest}
            onChange={(digest) => setChecks({ ...checks(), digest })}
          />
          <Checkbox
            label="Mentions only"
            checked={checks().mentions}
            onChange={(mentions) => setChecks({ ...checks(), mentions })}
          />
          <Checkbox label="Some projects" indeterminate />
          <Checkbox label="Disabled" disabled />
          <Checkbox label="Disabled, checked" checked disabled />
        </State>
        <State label="With description" stack>
          <Checkbox
            label="Notify watchers"
            description="Everyone watching the task gets an email when its status changes."
            checked
          />
        </State>
      </Specimen>
      <Specimen title="Radio group">
        <State label="Vertical with descriptions" stack>
          <RadioGroup
            label="Who can see this project"
            value={visibility()}
            onChange={setVisibility}
            options={[
              { value: "workspace", label: "Everyone in the workspace" },
              {
                value: "members",
                label: "Project members",
                description: "Others see that it exists, not its name.",
              },
              { value: "private", label: "Only me" },
            ]}
          />
        </State>
        <State label="Horizontal, invalid" stack>
          <RadioGroup
            label="Priority"
            orientation="horizontal"
            error="Choose a priority."
            options={[
              { value: "low", label: "Low" },
              { value: "medium", label: "Medium" },
              { value: "high", label: "High" },
            ]}
          />
        </State>
      </Specimen>
      <Specimen title="Switch and segmented control">
        <State label="Switch" stack>
          <Switch label="Email notifications" checked={on()} onChange={setOn} />
          <Switch label="Weekly summary" checked={false} />
          <Switch label="Locked by admin" checked disabled />
        </State>
        <State label="Segmented, text" stack>
          <SegmentedControl
            label="Period"
            value={range()}
            onChange={setRange}
            options={[
              { value: "day", label: "Day" },
              { value: "week", label: "Week" },
              { value: "month", label: "Month" },
            ]}
          />
        </State>
        <State label="Segmented, icons and text" stack>
          <SegmentedControl
            label="View"
            value={view()}
            onChange={setView}
            options={[
              { value: "board", label: "Board", icon: Columns3 },
              { value: "list", label: "List", icon: List },
              { value: "calendar", label: "Calendar", icon: CalendarDays },
            ]}
          />
        </State>
      </Specimen>
    </GalleryPage>
  )
}
