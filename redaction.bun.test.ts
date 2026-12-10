import { expect, test } from "bun:test";
import fc from "fast-check";
import { REDACTED, redactSensitiveText, truncateSafeText } from "./redaction";

test("MCP U/I11 redaction removes URL identity and repeated sensitive query values", () => {
  const logged = redactSensitiveText("GET https://fixture-user:fixture-password@local.test/path?mode=read&token=first-fake&token=second-fake");
  const url = new URL(logged.slice(4));
  expect(url.username).toBe("");
  expect(url.password).toBe("");
  expect([...url.searchParams.values()]).toEqual(["read", REDACTED]);
  expect(url.searchParams.get("mode")).toBe("read");
  expect(redactSensitiveText("unchanged https://local.test/path?mode=read")).toBe("unchanged https://local.test/path?mode=read");
  expect(redactSensitiveText("invalid URL http://[bad")).toBe("invalid URL http://[bad");
});

test("MCP U/I11 redaction removes credentials before bounding visible diagnostics", () => {
  expect(truncateSafeText("diagnostic", 10)).toBe("diagnostic");
  expect(truncateSafeText("diagnostics", 10)).toBe("diagnostic…(1 more chars)");
  expect(redactSensitiveText("Bearer fixture-credential-than-limit; timeout", 17))
    .toBe("Bearer [Redacted]…(9 more chars)");
});

test("MCP U/I11 redaction is idempotent and removes generated synthetic credentials", () => {
  const suffix = fc.array(fc.constantFrom(..."abcdef0123456789"), { minLength: 12, maxLength: 24 }).map(values => values.join(""));
  fc.assert(fc.property(suffix, token => {
    const input = `upstream timeout Bearer ${token}; client_secret='${token}'; sk-${token}`;
    const redacted = redactSensitiveText(input);
    expect(redacted).toBe(`upstream timeout Bearer ${REDACTED}; credential=${REDACTED}; ${REDACTED}`);
    expect(redacted).not.toContain(token);
    expect(redactSensitiveText(redacted)).toBe(redacted);
  }));
});
