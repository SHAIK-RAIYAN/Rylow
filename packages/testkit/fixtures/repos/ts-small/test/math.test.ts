import test from "node:test";
import assert from "node:assert";
import { add, multiply } from "../src/math.js";

test("add function", () => {
  assert.strictEqual(add(2, 3), 5);
});

test("multiply function", () => {
  assert.strictEqual(multiply(2, 3), 6);
});
