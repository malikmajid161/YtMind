export const CE_VERSION = 1;
export const REFERENCES = Object.freeze({
  none: "Observe execution only",
  sorted: "Return a sorted copy of the first list argument (ascending)",
  reversed: "Return a reversed copy of the first list argument",
  sum: "Return the sum of the first list argument",
  identity: "Return the first argument unchanged",
  examples: "Match the expected outputs I reviewed below",
});
export function boundedJSON(value, limit = 16000) {
  const seen = new Set();
  function visit(v, depth) {
    if (depth > 8) throw new Error("Input nesting exceeds eight levels.");
    if (v === null || typeof v === "boolean") return;
    if (typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 1e12)
      return;
    if (typeof v === "string" && v.length <= 2000) return;
    if (typeof v !== "object" || seen.has(v))
      throw new Error("Use bounded JSON values only.");
    seen.add(v);
    if (Array.isArray(v)) {
      if (v.length > 200)
        throw new Error("A list may contain at most 200 items.");
      for (const x of v) visit(x, depth + 1);
    } else {
      if (
        Object.getPrototypeOf(v) !== Object.prototype ||
        Object.keys(v).length > 50
      )
        throw new Error("Use a plain JSON object with at most 50 keys.");
      for (const [k, x] of Object.entries(v)) {
        if (/^__|password|cookie|api.?key|token|secret|otp|payment/i.test(k))
          throw new Error("Sensitive or reserved input fields are excluded.");
        visit(x, depth + 1);
      }
    }
    seen.delete(v);
  }
  visit(value, 0);
  if (JSON.stringify(value).length > limit)
    throw new Error("JSON exceeds the size limit.");
  return value;
}
export function validateExperiment(raw) {
  if (
    !raw ||
    typeof raw.code !== "string" ||
    !raw.code.trim() ||
    raw.code.length > 16000
  )
    throw new Error("Provide at most 16,000 characters of Python source.");
  if (!/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(raw.functionName || ""))
    throw new Error("Enter a public Python function name.");
  if (!(raw.oracle in REFERENCES))
    throw new Error("Choose a supported oracle.");
  if (!Array.isArray(raw.cases) || !raw.cases.length || raw.cases.length > 100)
    throw new Error("Provide 1–100 input cases.");
  for (const c of raw.cases) {
    if (!Array.isArray(c.args) || c.args.length > 6)
      throw new Error("Each case needs args (up to six positional arguments).");
    boundedJSON(c);
    if (raw.oracle === "examples" && !Object.hasOwn(c, "expected"))
      throw new Error("Every example needs a reviewed expected value.");
  }
  const provenance = raw.provenance;
  if (
    !provenance ||
    !["user", "source"].includes(provenance.kind) ||
    typeof provenance.label !== "string" ||
    !provenance.label.trim() ||
    provenance.label.length > 500
  )
    throw new Error("Code provenance is required.");
  if (
    provenance.kind === "source" &&
    (!provenance.sourceId ||
      typeof provenance.exactCode !== "string" ||
      provenance.exactCode !== raw.code)
  )
    throw new Error(
      "Extracted code must match its source exactly; edits become user-provided code.",
    );
  if (
    provenance.kind === "source" &&
    (typeof provenance.sourceId !== "string" ||
      provenance.sourceId.length > 300 ||
      (provenance.videoId !== undefined &&
        !/^[A-Za-z0-9_-]{11}$/.test(provenance.videoId)) ||
      (provenance.startTime !== undefined &&
        (!Number.isFinite(provenance.startTime) || provenance.startTime < 0)))
  )
    throw new Error("Invalid source identity or timestamp.");
  return {
    version: CE_VERSION,
    code: raw.code,
    functionName: raw.functionName,
    oracle: raw.oracle,
    cases: structuredClone(raw.cases),
    provenance: structuredClone(provenance),
    seed: Number.isInteger(raw.seed) ? raw.seed >>> 0 : 42,
    budget: Math.min(100, Math.max(1, Math.floor(Number(raw.budget) || 24))),
  };
}
export async function fingerprint(value) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(value)),
  );
  return [...new Uint8Array(bytes)]
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");
}
// Kept in a trusted UI closure. Model-supplied approval fields are never consulted.
export function createApprovalGate() {
  let approved = null;
  return {
    async approve(experiment) {
      approved = await fingerprint(validateExperiment(experiment));
      return approved;
    },
    async accepts(experiment) {
      return (
        approved !== null &&
        approved === (await fingerprint(validateExperiment(experiment)))
      );
    },
    clear() {
      approved = null;
    },
  };
}
export function classifyExecution(result, approved, oracle) {
  if (result.status !== "ok")
    return result.status === "exception" ? "Observed exception" : result.status;
  if (!approved || oracle === "none" || !result.oracleApplicable)
    return "Observed output · no applicable approved oracle";
  return result.matches
    ? "Matches approved oracle for this input"
    : "Reproduced oracle mismatch";
}
