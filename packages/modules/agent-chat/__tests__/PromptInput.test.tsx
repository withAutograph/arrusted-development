import { describe, expect, it, vi } from "vite-plus/test";
import { fireEvent, render } from "@testing-library/react";

import { PromptInput } from "../PromptInput";

describe("PromptInput running affordance", () => {
  it("shows an active Stop control while running when onStop is wired", () => {
    const { getByLabelText, queryByLabelText } = render(
      <PromptInput isRunning onStop={vi.fn()} onSend={vi.fn()} />,
    );
    const stop = getByLabelText("Stop");
    expect(stop).toBeTruthy();
    expect(stop.hasAttribute("disabled")).toBe(false);
    expect(queryByLabelText("Stop")).toBe(stop);
  });

  it("falls back to a spinner (no Stop) while running when onStop is absent", () => {
    const { container, queryByLabelText } = render(<PromptInput isRunning onSend={vi.fn()} />);
    expect(queryByLabelText("Stop")).toBeNull();
    expect(container.querySelector('[class*="animate-spin"]')).toBeTruthy();
  });

  it("shows the send arrow (no spinner) when idle and no onStop", () => {
    const { container, queryByLabelText } = render(<PromptInput onSend={vi.fn()} />);
    expect(queryByLabelText("Stop")).toBeNull();
    expect(container.querySelector('[class*="animate-spin"]')).toBeNull();
  });

  it("supports custom ariaLabel and submits on Enter while clearing input", () => {
    const onSend = vi.fn();
    const { getByRole } = render(<PromptInput ariaLabel="Reply to draft" onSend={onSend} />);
    const input = getByRole("textbox", { name: "Reply to draft" }) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "Looks good" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSend).toHaveBeenCalledWith("Looks good");
    expect(input.value).toBe("");
  });
});
