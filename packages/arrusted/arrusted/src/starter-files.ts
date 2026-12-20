import path from "node:path";

// Packaging and the source checkout fallback ship the same starter.
export const starterFilter = (src: string) =>
  !/\.test\.tsx?$/u.test(src) &&
  path.basename(src) !== "__tests__" &&
  !src.includes(`${path.sep}__tests__${path.sep}`);

export const starterSkillFilter = (src: string) => path.basename(src) !== "storybook-visual-qa";
