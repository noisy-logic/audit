import AtSign from "lucide-solid/icons/at-sign"
import { createSignal } from "solid-js"
import { DateField, DateRangeField, TimeField } from "../../src/date.tsx"
import { Field, Input, NumberField, SearchField, Textarea } from "../../src/field.tsx"
import { GalleryPage, Specimen, State } from "../specimen.tsx"
import { Checkbox, RadioGroup, SegmentedControl, Switch } from "../../src/choice.tsx"
import { Combobox, MultiSelect, Select } from "../../src/select.tsx"

export const Fields = () => {
  const [name, setName] = createSignal("Website relaunch")
  const [search, setSearch] = createSignal("")
  const [filled, setFilled] = createSignal("overdue invoices")
  const [seats, setSeats] = createSignal(25)
  const [date, setDate] = createSignal("2026-03-14")
  const [time, setTime] = createSignal("14:37")
  const [late, setLate] = createSignal("")
  const [range, setRange] = createSignal({ start: "2026-03-02", end: "2026-03-20" })
  const [badRange, setBadRange] = createSignal({ start: "2026-04-10", end: "2026-04-02" })
  return (
    <GalleryPage
      title="Fields"
      description="Labels above, help or errors below. A 1 px ring at 3:1, the accent at 1.5 px on focus."
    >
      <Specimen title="Text input">
        <State label="Default" stack>
          <Field label="Project name" help="Shown to everyone in the workspace.">
            <Input value={name()} onInput={(event) => setName(event.currentTarget.value)} />
          </Field>
        </State>
        <State label="Placeholder and icon" stack>
          <Field label="Email">
            <Input type="email" icon={AtSign} placeholder="name@company.com" autocomplete="off" />
          </Field>
        </State>
        <State label="Unit and optional hint" stack>
          <Field label="Retention" hint="optional">
            <Input
              inputMode="numeric"
              value="90"
              end={<span class="text-base text-fg-subtle">days</span>}
            />
          </Field>
        </State>
        <State label="Invalid" stack>
          <Field label="Slug" error="Use lowercase letters, digits and dashes." required>
            <Input value="Website Relaunch!" />
          </Field>
        </State>
        <State label="Disabled" stack>
          <Field label="Workspace id">
            <Input value="ws_8f2k1m" disabled />
          </Field>
        </State>
        <State label="Read only" stack>
          <Field label="Created by">
            <Input value="Ana Ribeiro" readOnly />
          </Field>
        </State>
        <State label="Small (26 px, inside cards)" stack>
          <Field label="Rename">
            <Input size="sm" value="Q3 roadmap" />
          </Field>
        </State>
      </Specimen>
      <Specimen title="Textarea and number">
        <State label="Textarea" stack>
          <Field label="Description" help="Markdown works here.">
            <Textarea placeholder="What is this project for?" />
          </Field>
        </State>
        <State label="Number with unit" stack>
          <NumberField
            label="Seats"
            value={seats()}
            onChange={setSeats}
            min={1}
            max={500}
            unit="people"
            help="↑/↓ step by one."
          />
        </State>
        <State label="Number, invalid" stack>
          <NumberField
            label="Upload limit"
            value={0}
            min={1}
            unit="MB"
            error="Must be at least 1 MB."
          />
        </State>
      </Specimen>
      <Specimen title="Search">
        <State label="Empty, with shortcut" stack>
          <SearchField
            value={search()}
            onValueChange={setSearch}
            placeholder="Search tasks"
            shortcut="/"
          />
        </State>
        <State label="With text (Escape clears)" stack>
          <SearchField value={filled()} onValueChange={setFilled} placeholder="Search tasks" />
        </State>
        <State label="Small, inside a card" stack>
          <SearchField size="sm" value="" onValueChange={() => {}} placeholder="Search members" />
        </State>
      </Specimen>
      <Specimen title="Dates and times" note="Any minute can be typed: 1437, 2:37pm, 9">
        <State label="Date" stack>
          <DateField
            label="Due date"
            value={date()}
            onChange={setDate}
            help="Type it or pick it."
          />
        </State>
        <State label="Time" stack>
          <TimeField
            label="Starts at"
            value={time()}
            onChange={setTime}
            help="↑/↓ one minute, Shift 15."
          />
        </State>
        <State label="Time, invalid entry" stack>
          <TimeField
            label="Reminder"
            value={late()}
            onChange={setLate}
            error="Enter a time like 14:30"
          />
        </State>
        <State label="Date range" stack>
          <DateRangeField
            label="Sprint"
            value={range()}
            onChange={setRange}
            orderError="Ends before it starts."
          />
        </State>
        <State label="Date range, reversed" stack>
          <DateRangeField
            label="Leave"
            value={badRange()}
            onChange={setBadRange}
            orderError="Ends before it starts."
          />
        </State>
      </Specimen>
      <Specimen
        title="Disabled and read only"
        note="Disabled: half opacity. Read only: the elevated fill, still focusable"
      >
        <State label="Select" stack>
          <Select
            label="Region, disabled"
            options={[{ value: "eu", label: "Europe (Frankfurt)" }]}
            value="eu"
            disabled
          />
          <Select
            label="Plan, read only"
            options={[{ value: "team", label: "Team" }]}
            value="team"
            readOnly
          />
        </State>
        <State label="Combobox and multi-select" stack>
          <Combobox
            label="Owner, disabled"
            options={[{ value: "ana", label: "Ana Ribeiro" }]}
            value="ana"
            disabled
          />
          <MultiSelect
            label="Watchers, read only"
            options={[{ value: "ana", label: "Ana Ribeiro" }]}
            value={["ana"]}
            onChange={() => {}}
            readOnly
          />
        </State>
        <State label="Number and text" stack>
          <NumberField label="Seats, disabled" value={25} disabled />
          <NumberField label="Storage, read only" value={50} unit="GB" readOnly />
          <Field label="Notes, read only">
            <Textarea value="Renewed every January." readOnly />
          </Field>
          <Field label="Notes, disabled">
            <Textarea value="Renewed every January." disabled />
          </Field>
        </State>
        <State label="Date and time" stack>
          <DateField label="Start, disabled" value="2026-03-02" onChange={() => {}} disabled />
          <TimeField label="Reminder, read only" value="09:00" onChange={() => {}} readOnly />
        </State>
        <State label="Choices" stack>
          <Checkbox label="Archived, disabled" checked disabled />
          <Checkbox label="Billing contact, read only" checked readOnly />
          <Switch label="Two-factor, read only" checked readOnly />
          <RadioGroup
            label="Visibility, disabled"
            disabled
            value="members"
            options={[
              { value: "workspace", label: "Workspace" },
              { value: "members", label: "Members" },
            ]}
          />
          <SegmentedControl
            label="Period"
            value="week"
            onChange={() => {}}
            options={[
              { value: "day", label: "Day" },
              { value: "week", label: "Week" },
              { value: "month", label: "Month", disabled: true },
            ]}
          />
        </State>
      </Specimen>
    </GalleryPage>
  )
}
