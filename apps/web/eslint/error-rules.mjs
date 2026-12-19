/**
 * DESIGN_SYSTEM.md section 7: a server message is never rendered. Reading `.message`
 * from a caught error (or from `result.error` / `settled.reason`) is banned, whether it
 * goes to a toast, to JSX, or into state on the way there.
 *
 * Use instead: `errorCopy(error, fallback)` from src/lib/reason-copy.ts, or
 * `authErrorMessage(error, fallback)` from src/lib/auth-errors.ts.
 *
 * Escape hatches, in order of preference:
 * 1. A sentence the web app wrote itself: `throw new CopyError("...")`; errorCopy returns it.
 * 2. Comparing the value (`err.message === "FORBIDDEN"`) is allowed: nothing is shown.
 * 3. Anything else: `// eslint-disable-next-line codec/no-raw-error-message -- <reason>`.
 */
const ERROR_NAME = /^(err|error|e|cause|failure)$|(Error|Err)$/;
const COMPARISONS = new Set(["===", "!==", "==", "!="]);
const WRAPPERS = new Set(["TSAsExpression", "TSNonNullExpression", "TSSatisfiesExpression", "ChainExpression"]);

const unwrap = (node) => (node && WRAPPERS.has(node.type) ? unwrap(node.expression) : node);

/** True for a catch clause binding or the parameter of a rejection callback. */
function isCaughtBinding(variable) {
  return variable.defs.some((def) => {
    if (def.type === "CatchClause") return true;
    if (def.type !== "Parameter") return false;
    const fn = def.node;
    const call = fn.parent;
    if (call?.type !== "CallExpression" || call.callee.type !== "MemberExpression") return false;
    if (fn.params[0] !== def.name) return false;
    const method = call.callee.property.name;
    return (method === "catch" && call.arguments[0] === fn) || (method === "then" && call.arguments[1] === fn);
  });
}

export const noRawErrorMessage = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      raw: "A caught error's message is server text. Use errorCopy() or authErrorMessage() (see eslint/error-rules.mjs).",
    },
  },
  create(context) {
    const variableOf = (identifier) => {
      for (let scope = context.sourceCode.getScope(identifier); scope; scope = scope.upper) {
        const found = scope.set.get(identifier.name);
        if (found) return found;
      }
      return null;
    };
    const isErrorLike = (node) => {
      const target = unwrap(node);
      if (target?.type === "MemberExpression") return ["error", "reason"].includes(target.property.name);
      if (target?.type !== "Identifier") return false;
      const variable = variableOf(target);
      return ERROR_NAME.test(target.name) || (variable !== null && isCaughtBinding(variable));
    };
    const takesMessage = (pattern) =>
      pattern?.type === "ObjectPattern" && pattern.properties.some((p) => p.key?.name === "message");
    const report = (node) => context.report({ node, messageId: "raw" });

    return {
      MemberExpression(node) {
        const name = node.computed ? node.property.value : node.property.name;
        if (name !== "message" || !isErrorLike(node.object)) return;
        const outer = node.parent.type === "ChainExpression" ? node.parent.parent : node.parent;
        if (outer.type === "BinaryExpression" && COMPARISONS.has(outer.operator)) return;
        report(node);
      },
      CatchClause(node) {
        if (takesMessage(node.param)) report(node.param);
      },
      VariableDeclarator(node) {
        if (takesMessage(node.id) && node.init && isErrorLike(node.init)) report(node.id);
      },
      "CallExpression[callee.name='String']"(node) {
        if (node.arguments[0] && isErrorLike(node.arguments[0])) report(node);
      },
    };
  },
};
