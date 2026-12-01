import { describe, expect, it } from "vitest";
import { flattenParams } from "../../src/moodle/params.js";

describe("flattenParams", () => {
  it("flattens arrays and nested objects in Moodle's format", () => {
    expect(
      flattenParams({
        courseids: [1, 2],
        options: [{ name: "excludemodules", value: true }],
        skip: undefined,
        nothing: null,
        q: "лаб",
      }),
    ).toEqual([
      ["courseids[0]", "1"],
      ["courseids[1]", "2"],
      ["options[0][name]", "excludemodules"],
      ["options[0][value]", "1"],
      ["q", "лаб"],
    ]);
  });

  it("encodes booleans as 1/0", () => {
    expect(flattenParams({ a: false, b: true })).toEqual([
      ["a", "0"],
      ["b", "1"],
    ]);
  });
});
