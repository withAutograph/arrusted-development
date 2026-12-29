// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vite-plus/test";

import { DateField } from "../DateField";
import { Checkbox, TextField, Toggle } from "../FormControls";
import { FormModal } from "../FormModal";
import { SegmentedControl } from "../SegmentedControl";
import { SearchableListbox } from "../searchable-listbox";

afterEach(cleanup);

const noop = () => {};
const site = { id: "site-8" };
function Fields({ active }: { active: boolean }) {
  return (
    <>
      <TextField name="title" defaultValue="Inspection" />
      <Checkbox name="urgent" label="Urgent" checked={active} onCheckedChange={noop} />
      <Toggle name="notify" label="Notify" checked={active} onCheckedChange={noop} />
      <DateField name="due" ariaLabel="Due" value="2027-03-04" disabled={!active} onChange={noop} />
      <SegmentedControl
        name="state"
        value={active ? "open" : "closed"}
        options={[
          { value: "open", label: "Open" },
          { value: "closed", label: "Closed" },
        ]}
        onChange={noop}
      />
      <SearchableListbox
        name="site"
        ariaLabel="Site"
        placeholder="Find a site"
        query="North"
        options={[{ label: "North", searchText: "North", value: site }]}
        value={active ? site : null}
        getOptionKey={(option) => option.id}
        onValueChange={noop}
        onQueryChange={noop}
      />
    </>
  );
}

it("submits the selected key and stored values through FormModal", () => {
  let entries: [string, FormDataEntryValue][] = [];
  render(
    <FormModal
      open
      title="Create task"
      onClose={noop}
      onSubmit={(data) => {
        entries = [...data.entries()];
      }}
    >
      <Fields active />
    </FormModal>,
  );
  fireEvent.submit(screen.getByLabelText("Due").closest("form")!);
  expect(entries).toEqual([
    ["title", "Inspection"],
    ["urgent", "on"],
    ["notify", "on"],
    ["due", "2027-03-04"],
    ["state", "open"],
    ["site", "site-8"],
  ]);
});

it("serializes current values, omitting unchecked, disabled and unselected controls", () => {
  const view = (active: boolean) => (
    <form>
      <Fields active={active} />
      <Toggle name="disabled" checked disabled onCheckedChange={noop} />
      <Checkbox checked label="Unnamed" onCheckedChange={noop} />
    </form>
  );
  const { container, rerender } = render(view(true));
  rerender(view(false));
  expect([...new FormData(container.querySelector("form")!).entries()]).toEqual([
    ["title", "Inspection"],
    ["state", "closed"],
  ]);
});

it("submits each enabled, checked value under the same name", () => {
  const group = (north: boolean) => (
    <form>
      <Checkbox name="sites" value="north" checked={north} onCheckedChange={noop} />
      <Checkbox name="sites" value="south" checked onCheckedChange={noop} />
      <Checkbox name="sites" value="west" checked disabled onCheckedChange={noop} />
    </form>
  );
  const { container, rerender } = render(group(true));
  const sites = () => new FormData(container.querySelector("form")!).getAll("sites");
  expect(sites()).toEqual(["north", "south"]);
  rerender(group(false));
  expect(sites()).toEqual(["south"]);
});
