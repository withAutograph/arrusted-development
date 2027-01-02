import { isPdfValue, type DataField } from "arrusted/data";

export function displayValue(field: DataField, value: unknown) {
  if (value == null || value === "" || (Array.isArray(value) && !value.length))
    return <span className="text-[var(--color-text-muted)]">Empty</span>;
  if (field.type === "enum")
    return String(field.option_set?.find((option) => option.id === value)?.label ?? value);
  if (field.type === "money_rate") {
    const { amount, currency, period } = value as {
      amount: string;
      currency: string;
      period: string;
    };
    return [amount, currency, period].join(" ");
  }
  if (field.type === "pdf" && isPdfValue(value)) return value.filename;
  if (field.type === "json") return JSON.stringify(value, null, 2);
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return Array.isArray(value) ? value.join(", ") : String(value);
}
