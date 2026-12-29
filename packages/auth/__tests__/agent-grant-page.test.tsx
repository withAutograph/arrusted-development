import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { AgentGrantPage } from "../components/auth/agent-grant";

const context = (picked: { id: string; name: string } | null) => ({
  app: { id: "canvas", resource: "https://example.test/canvas/api/mcp" },
  client: { name: "Test agent", uri: null, verifiedDomain: null },
  organizations: [
    { id: "org-a", name: "Org A" },
    { id: "org-b", name: "Org B" },
  ],
  picked,
  requestsDraftSubmission: false,
  requestsWholeSessionSubmission: false,
  requestsDraftApproval: false,
  requestsDraftRevision: false,
  requestsStagedPublication: false,
});

const wholeSessionAction = "Send all staged changes to Review, including edits by other people";
const approvalAction = "Approve and apply any draft you can approve";
const revisionAction = "Revise the specific pending draft you name and leave it in Review";
const publicationAction =
  "Publish its own staged changes directly, without draft approval, when you ask";

describe("agent grant consent page", () => {
  const assign = vi.fn();
  beforeEach(() => {
    window.history.replaceState(null, "", "/auth/oauth/consent?client_id=c&sig=s");
    vi.spyOn(window, "location", "get").mockReturnValue({
      ...window.location,
      search: "?client_id=c&sig=s",
      assign,
    } as Location);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    assign.mockReset();
  });

  const respond = (body: unknown) =>
    vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify(body), { status: 200 }));

  it("returns to the organization step with the same signed request when nothing is picked", async () => {
    respond(context(null));
    render(<AgentGrantPage step="consent" />);
    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith("/auth/oauth/organization?client_id=c&sig=s"),
    );
  });

  it("offers Allow for the picked organization", async () => {
    respond(context({ id: "org-a", name: "Org A" }));
    render(<AgentGrantPage step="consent" />);
    expect(await screen.findByText("Org A")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Allow" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    expect(
      screen.getByText("Inspect saved drafts you can read in Review if the app allows it"),
    ).toBeTruthy();
    expect(
      screen.getByText(/See recent published changes and pending draft summaries/),
    ).toBeTruthy();
    expect(screen.getByText("Approve drafts")).toBeTruthy();
    expect(screen.getByText("Write records directly")).toBeTruthy();
    expect(screen.queryByText(/Submit its own staged changes/u)).toBeNull();
    expect(screen.queryByText(/Only allow an agent you trust/)).toBeNull();
    expect(screen.queryByText(wholeSessionAction)).toBeNull();
    expect(screen.queryByText(approvalAction)).toBeNull();
    expect(screen.queryByText(revisionAction)).toBeNull();
    expect(screen.queryByText(publicationAction)).toBeNull();
    expect(screen.getByText("Revise saved drafts")).toBeTruthy();
    expect(assign).not.toHaveBeenCalled();
  });

  it("shows draft submission only when the signed request includes it", async () => {
    respond({ ...context({ id: "org-a", name: "Org A" }), requestsDraftSubmission: true });
    render(<AgentGrantPage step="consent" />);
    expect(
      await screen.findByText("Submit its own staged changes for Review and check the outcome"),
    ).toBeTruthy();
    expect(screen.getByText("Approve drafts")).toBeTruthy();
    expect(screen.queryByText(/Only allow an agent you trust/)).toBeNull();
    expect(screen.queryByText(wholeSessionAction)).toBeNull();
    expect(screen.queryByText(approvalAction)).toBeNull();
  });

  it("explains that whole-session submission sends work to Review", async () => {
    respond({
      ...context({ id: "org-a", name: "Org A" }),
      requestsDraftSubmission: true,
      requestsWholeSessionSubmission: true,
    });
    render(<AgentGrantPage step="consent" />);
    expect(await screen.findByText(wholeSessionAction)).toBeTruthy();
    expect(screen.getByText(/won’t ask you again for each action/)).toBeTruthy();
    expect(screen.getByText("Approve drafts")).toBeTruthy();
    expect(screen.queryByText(approvalAction)).toBeNull();
  });

  it("explains instructed approval without implying any submission authority", async () => {
    respond({ ...context({ id: "org-a", name: "Org A" }), requestsDraftApproval: true });
    render(<AgentGrantPage step="consent" />);
    expect(await screen.findByText(approvalAction)).toBeTruthy();
    expect(screen.getByText(/won’t ask you again for each action/)).toBeTruthy();
    expect(screen.getByText("Write records directly")).toBeTruthy();
    expect(screen.queryByText("Approve drafts")).toBeNull();
    expect(screen.queryByText(/Submit its own staged changes/u)).toBeNull();
    expect(screen.queryByText(wholeSessionAction)).toBeNull();
    expect(screen.queryByText(revisionAction)).toBeNull();
  });

  it("discloses instructed revision while retaining the approval restriction", async () => {
    respond({ ...context({ id: "org-a", name: "Org A" }), requestsDraftRevision: true });
    render(<AgentGrantPage step="consent" />);
    expect(await screen.findByText(revisionAction)).toBeTruthy();
    expect(screen.getByText(/won’t ask you again for each action/)).toBeTruthy();
    expect(screen.getByText("Approve drafts")).toBeTruthy();
    expect(screen.queryByText("Revise saved drafts")).toBeNull();
    expect(screen.queryByText(approvalAction)).toBeNull();
  });

  it("discloses instructed publication and keeps draft permissions separate", async () => {
    respond({ ...context({ id: "org-a", name: "Org A" }), requestsStagedPublication: true });
    render(<AgentGrantPage step="consent" />);
    expect(await screen.findByText(publicationAction)).toBeTruthy();
    expect(screen.getByText(/won’t ask you again for each action/)).toBeTruthy();
    expect(screen.getByText("Approve drafts")).toBeTruthy();
    expect(screen.getByText("Revise saved drafts")).toBeTruthy();
    expect(screen.queryByText(/Submit its own staged changes/u)).toBeNull();
    expect(screen.queryByText(wholeSessionAction)).toBeNull();
    expect(screen.queryByText("Write records directly")).toBeNull();
  });

  it("names the app and the next step when no organization gives access", async () => {
    respond({
      ...context(null),
      app: { ...context(null).app, id: "comp-canvas" },
      organizations: [],
    });
    render(<AgentGrantPage step="organization" />);
    expect(
      await screen.findByText(
        "None of your organizations gives you access to Comp canvas. Ask your Autograph admin to give you access.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/comp-canvas/u)).toBeNull();
  });
});
