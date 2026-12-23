import { expect, test } from "vite-plus/test";
import { signInDestination } from "./destination";

test("returns to the requested view in this application", () => {
  const origin = "https://app.example";
  const view = "/review/42?filter=pending#changes";
  expect(signInDestination(view, origin)).toBe(view);
  expect(signInDestination("https://other.example/", origin)).toBe("/");
  expect(signInDestination("//other.example/", origin)).toBe("/");
  expect(signInDestination("", origin)).toBe("/");
});
