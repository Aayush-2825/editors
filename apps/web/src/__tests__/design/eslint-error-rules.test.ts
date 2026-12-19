import { Linter } from "eslint";
import { describe, expect, it } from "vitest";
import { noRawErrorMessage } from "../../../eslint/error-rules.mjs";

const linter = new Linter();
const config = [
  {
    languageOptions: {
      ecmaVersion: 2022 as const,
      sourceType: "module" as const,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: { codec: { rules: { "no-raw-error-message": noRawErrorMessage } } },
    rules: { "codec/no-raw-error-message": "error" as const },
  },
];

const messages = (code: string) => linter.verify(code, config, "x.js").map((m) => m.message);

describe("codec/no-raw-error-message", () => {
  it.each([
    ["try { a(); } catch (err) { toast.error(err.message); }", "toast"],
    ["try { a(); } catch (err) { setError(err instanceof E ? err.message : 'x'); }", "state on the way to JSX"],
    ["try { a(); } catch (problem) { toast(problem?.message); }", "any catch binding name"],
    ["p.catch((x) => setError(x.message));", ".catch callback"],
    ["p.then(ok, (x) => setError(x.message));", ".then rejection callback"],
    ["const el = <p>{error.message}</p>;", "JSX"],
    ["setError(res.error.message ?? 'x');", "a result's error"],
    ["setError(result.reason.message);", "a settled rejection"],
    ["try { a(); } catch (err) { const { message } = err; toast(message); }", "destructuring"],
    ["try { a(); } catch ({ message }) { toast(message); }", "destructured catch"],
    ["try { a(); } catch (err) { toast(String(err)); }", "String()"],
  ])("rejects %s (%s)", (code) => {
    expect(messages(code).length).toBeGreaterThan(0);
  });

  it.each([
    "try { a(); } catch (err) { toast.error(errorCopy(err)); }",
    "try { a(); } catch (err) { if (err.message === 'FORBIDDEN') stop(); }",
    "const el = <span>{item.message}</span>;",
    "append(res.message);",
  ])("accepts %s", (code) => {
    expect(messages(code)).toEqual([]);
  });
});
