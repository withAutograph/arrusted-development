# Record Detail

Use `useRecordDetailEditor` for the ephemeral mechanics of inspecting and
editing one record: draft values, dirty-field calculation, save outcomes, and
record-to-record session changes. The consuming application owns record reads,
permissions, schema-to-field mapping, persistence, navigation, resource-state
presentation, and any Sheet, footer, or close-confirmation workflow.

```tsx
import { useRecordDetailEditor } from "@modules/record-detail";

function useItemDetail(props: {
  item: { id: string; name: string; description: string };
  saveItem: (values: {
    name: string;
    description: string;
  }) => Promise<
    | { status: "saved"; values: { name: string; description: string } }
    | { status: "invalid"; fieldErrors: Record<string, string>; message?: string }
    | { status: "conflict"; message: string }
    | { status: "error"; message: string }
  >;
}) {
  return useRecordDetailEditor({
    recordKey: props.item.id,
    values: { name: props.item.name, description: props.item.description },
    onSave: (values) => {
      if (typeof values.name !== "string" || typeof values.description !== "string") {
        return {
          status: "invalid",
          fieldErrors: { name: "Name and description are required." },
        };
      }
      return props.saveItem({ name: values.name, description: values.description });
    },
  });
}
```

The save callback must return canonical values after a successful write. The
hook does not call a client, interpret transport errors, infer permissions,
compile a kernel mutation, or prescribe how an application renders the editor.

Apps may bind the controller to the neutral `RecordDetailPanel` composition,
but application chrome and close behavior remain app-local until multiple real
consumers prove a shared workflow.
