import { describe, expect, it } from "vitest";

import * as canvas from "../src/canvas/index";
import * as canvasClient from "../src/canvas/client";
import * as canvasProtocol from "../src/canvas/protocol";
import * as canvasServer from "../src/canvas/server";

describe("arrusted/canvas subpath exports", () => {
  it("exports canvas UI, memory client, and layout helpers", () => {
    expect(typeof canvas.Canvas).toBe("function");
    expect(typeof canvas.createMemoryCanvasClient).toBe("function");
    expect(typeof canvas.parseLayout).toBe("function");
  });

  it("exports canvas-host client, server, and protocol helpers", () => {
    expect(typeof canvasClient.createCanvasHttpClient).toBe("function");
    expect(typeof canvasServer.createCanvasHost).toBe("function");
    expect(canvasProtocol.draftPaths).toBeDefined();
  });
});
