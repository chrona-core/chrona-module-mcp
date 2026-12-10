import { expect, test } from "bun:test";
import fc from "fast-check";
import { validate } from "./validation";

const schema = {
  type: "object",
  required: ["text", "priority", "tags"],
  properties: {
    text: { $ref: "#/$defs/message~1text~0" },
    priority: { type: "integer", exclusiveMinimum: 0, exclusiveMaximum: 10, multipleOf: 2 },
    tags: { type: "array", minItems: 1, maxItems: 4, uniqueItems: true, items: { enum: ["open", "done", "queued", "failed"] } },
    choice: { oneOf: [{ const: null }, { type: "boolean" }] },
  },
  $defs: { "message/text~": { type: "string", minLength: 1, maxLength: 8, pattern: "^\\S+$" } },
  additionalProperties: false,
};

const legalMessage = fc.record({
  text: fc.array(fc.constantFrom("a", "中", "🙂", "é"), { minLength: 1, maxLength: 8 }).map(characters => characters.join("")),
  priority: fc.constantFrom(2, 4, 6, 8),
  tags: fc.uniqueArray(fc.constantFrom("open", "done", "queued", "failed"), { minLength: 1, maxLength: 4 }),
  choice: fc.constantFrom(null, true, false),
});

const invalidMessage = fc.tuple(legalMessage, fc.constantFrom(
  (message: object) => ({ ...message, text: "" }),
  (message: object) => ({ ...message, text: "🙂".repeat(9) }),
  (message: object) => ({ ...message, text: "中 文" }),
  (message: object) => ({ ...message, priority: 0 }),
  (message: object) => ({ ...message, priority: 10 }),
  (message: object) => ({ ...message, priority: 3 }),
  (message: object) => ({ ...message, tags: [] }),
  (message: object) => ({ ...message, tags: ["open", "done", "queued", "failed", "open"] }),
  (message: object) => ({ ...message, tags: ["done", "done"] }),
  (message: object) => ({ ...message, choice: "false" }),
  (message: object) => ({ ...message, caller: "owner" }),
)).map(([message, invalidate]) => invalidate(message));

test("MCP U/I11 validation preserves generated legal JSON arguments", () => {
  fc.assert(fc.property(legalMessage, message => {
    const parsed = JSON.parse(JSON.stringify(message));
    expect(() => validate(schema, parsed)).not.toThrow();
    expect(parsed).toEqual(message);
  }), { examples: [[{ text: "🙂".repeat(8), priority: 8, tags: ["open", "done", "queued", "failed"], choice: null }]] });
});

test("MCP U/I11 validation rejects generated invalid arguments", () => {
  fc.assert(fc.property(invalidMessage, message => {
    expect(() => validate(schema, JSON.parse(JSON.stringify(message)))).toThrow(expect.objectContaining({ code: "invalid" }));
  }));
});

test("MCP U/I11 validation rejects unresolvable schemas and checks exact nested values", () => {
  for (const reference of ["#/missing", "https://fixture.invalid/schema", "#/$defs/cycle"]) {
    const recursive = { $ref: reference, $defs: { cycle: { $ref: "#/$defs/cycle" } } };
    expect(() => validate(recursive, {})).toThrow(expect.objectContaining({ code: "invalid_schema" }));
  }
  const constrained = {
    type: "object", minProperties: 1, maxProperties: 2,
    additionalProperties: { allOf: [{ type: "array" }, { not: { const: [] } }], enum: [[{ a: 1, b: [2] }]] },
  };
  expect(() => validate(constrained, { row: [{ b: [2], a: 1 }] })).not.toThrow();
  for (const message of [{}, { a: [], b: [], c: [] }, { row: [] }, { row: [{ b: [2], c: 1 }] }]) {
    expect(() => validate(constrained, message)).toThrow(expect.objectContaining({ code: "invalid" }));
  }
});
