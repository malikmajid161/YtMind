import {
  REFERENCES,
  createApprovalGate,
  validateExperiment,
} from "../agents/counterexample-contract.js";
import { CounterexampleRunner } from "../agents/counterexample-runner.js";
import { runSearch } from "../agents/counterexample-engine.js";
import { runMutationAudit } from "../agents/counterexample-mutations.js";
const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
function download(text, name, type = "text/plain") {
  const u = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = u;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(u), 1000);
}
export function openCounterexampleLab({ api, session, frames = [] }) {
  document.querySelector("#counterexample-dialog")?.close();
  document.querySelector("#counterexample-dialog")?.remove();
  const dialog = document.createElement("dialog");
  dialog.id = "counterexample-dialog";
  dialog.className = "ce-dialog";
  dialog.innerHTML = `<div class="ce-header"><div><small>EVIDENCE INTO EXPERIMENTS</small><h2>Find where the explanation breaks.</h2></div><button class="secondary" data-ce="close" aria-label="Close Counterexample Lab">×</button></div><p>Test a small Python function, investigate edge cases and keep a replayable trail back to your source.</p><p class="muted">Functions only. No imports, network or real files. English explanations; original code stays unchanged.</p><div class="toolbar"><button class="secondary" data-ce="extract" ${!session || session.captionStatus === "page" ? "disabled" : ""}>Use captured code</button><label class="secondary">Import .py file<input id="ce-file" type="file" accept=".py,.txt" hidden></label></div><div id="ce-snippets"></div><label for="ce-code">Python function</label><textarea id="ce-code" rows="9" maxlength="16000" spellcheck="false" placeholder="Paste a function from your tutorial"></textarea><div class="ce-grid"><div><label for="ce-function">Function to call</label><input id="ce-function" value="solve" maxlength="64"></div><div><label for="ce-oracle">What should it do?</label><select id="ce-oracle">${Object.entries(
    REFERENCES,
  )
    .map(([k, v]) => `<option value="${k}">${esc(v)}</option>`)
    .join(
      "",
    )}</select></div></div><label for="ce-cases">Input cases · JSON</label><textarea id="ce-cases" rows="4" spellcheck="false">[{"args":[[3,1,2]]}]</textarea><p class="muted">Use {"args":[...]} for positional arguments. Reviewed examples also need "expected". New expected outputs suggested by AI remain unverified.</p><div class="ce-grid"><div><label for="ce-strategy">Search technique</label><select id="ce-strategy"><option value="adaptive">Adaptive search + shrinking</option><option value="boundary">Boundary cases</option><option value="random">Seeded random cases</option><option value="llm">AI-proposed cases</option><option value="differential">Reference comparison</option><option value="metamorphic">Metamorphic relations + reference</option><option value="mutation">Mutation test my cases</option></select></div><div><label for="ce-budget">Execution budget (includes replay)</label><input id="ce-budget" type="number" min="1" max="100" value="24"><label for="ce-seed">Reproducible seed</label><input id="ce-seed" type="number" value="42"></div></div><label class="ce-approval"><input id="ce-approve" type="checkbox"> I reviewed this function, inputs and expected behavior. Use this oracle for this revision.</label><div class="toolbar"><button class="secondary" data-ce="propose">Suggest edge cases</button><button class="primary" data-ce="run">Run investigation ↗</button><button class="secondary" data-ce="compare">Compare techniques</button><button class="secondary" data-ce="stop">Stop</button></div><div id="ce-status" role="status" aria-live="polite">Ready. Nothing has been executed.</div><div id="ce-proposal"></div><div id="ce-results"></div><div class="toolbar"><button class="secondary" data-ce="repair" disabled>Propose a repair</button><button class="secondary" data-ce="export" disabled>Export replay bundle</button><button class="secondary" data-ce="markdown" disabled>Download report</button></div><p class="muted">A passing test is not proof of correctness. Exceptions may be intentional. Timeout means the execution budget was exceeded. Worker memory has no hard quota.</p>`;
  document.body.append(dialog);
  dialog.showModal();
  const aiLabel = document.createElement("label");
  aiLabel.className = "ce-approval";
  aiLabel.innerHTML =
    '<input id="ce-ai-refine" type="checkbox"> Let AI refine adaptive search from execution feedback (at most two additional requests).';
  dialog.querySelector("#ce-approve").closest("label").before(aiLabel);
  const $ = (s) => dialog.querySelector(s),
    gate = createApprovalGate(),
    runner = new CounterexampleRunner();
  let provenance = { kind: "user", label: "User-provided Python source" },
    proposed = [],
    reports = [],
    controller,
    busy = false,
    epoch = 0,
    aiCalls = 0;
  const status = (t) => {
    $("#ce-status").textContent = t;
  };
  const stop = () => {
    epoch++;
    controller?.abort();
    runner.stop();
    status("Stopped. Completed reports remain available.");
  };
  const experiment = () =>
    validateExperiment({
      code: $("#ce-code").value,
      functionName: $("#ce-function").value,
      oracle: $("#ce-oracle").value,
      cases: JSON.parse($("#ce-cases").value),
      seed: Number($("#ce-seed").value),
      budget: Number($("#ce-budget").value),
      provenance,
    });
  function renderReports() {
    $("#ce-results").innerHTML = reports
      .map(
        (r) =>
          `<article class="ce-report"><h3>${esc(r.strategy)} · ${r.executions} executions</h3><p>${r.discoveries.filter((d) => d.reproduced).length} replayed findings · ${(r.elapsedMs / 1000).toFixed(1)} seconds</p><p>${esc(r.scope)}</p>${r.discoveries.map((d) => `<div class="source-proof"><strong>${esc(d.kind)}${d.exception ? ` · ${esc(d.exception)}` : ""}</strong><p>${d.reproduced ? "Reproduced" : "Replay not established"}</p><pre>${esc(JSON.stringify(d.minimal.args, null, 2))}</pre></div>`).join("") || "<p>No failure found within this budget.</p>"}<details><summary>All executions and observed outputs</summary>${r.trace.map((t) => `<div class="source-proof"><strong>${t.index}. ${esc(t.label)}</strong><p>${esc(t.phase)} · ${t.ms.toFixed(0)} ms</p><pre>${esc(JSON.stringify({ args: t.case.args, ...t.result, ...(t.relation ? { relation: t.relation } : {}) }, null, 2))}</pre></div>`).join("")}</details></article>`,
      )
      .join("");
    for (const b of dialog.querySelectorAll(
      '[data-ce="export"],[data-ce="markdown"],[data-ce="repair"]',
    ))
      b.disabled = !reports.length;
    for (const [i, r] of reports.entries())
      if (r.mutants) {
        const block = document.createElement("details");
        const summary = document.createElement("summary");
        summary.textContent = `Mutation sensitivity · original control ${r.originalPasses ? "passed" : "did not pass"}`;
        block.append(summary);
        for (const m of r.mutants) {
          const p = document.createElement("p");
          p.textContent = `${m.label}: ${m.status} · ${m.tested} executions`;
          block.append(p);
        }
        $("#ce-results").children[i].append(block);
      }
  }
  function setBusy(value) {
    busy = value;
    for (const b of dialog.querySelectorAll(
      '[data-ce="run"],[data-ce="compare"],[data-ce="propose"],[data-ce="extract"],[data-ce="repair"]',
    ))
      b.disabled = value;
    for (const el of dialog.querySelectorAll("textarea,select,input"))
      el.disabled = value;
  }
  dialog.addEventListener("input", (e) => {
    if (e.target.id === "ce-approve") return;
    gate.clear();
    $("#ce-approve").checked = false;
    if (e.target.id === "ce-code") {
      provenance = {
        kind: "user",
        label: "User-provided or edited Python source",
      };
      proposed = [];
    }
  });
  $("#ce-file").onchange = async (e) => {
    try {
      const f = e.target.files[0];
      if (!f) return;
      if (f.size > 16000)
        throw new Error("Choose a source file smaller than 16 KB.");
      $("#ce-code").value = await f.text();
      provenance = { kind: "user", label: `Imported ${f.name.slice(0, 150)}` };
      gate.clear();
      $("#ce-approve").checked = false;
      status("File loaded. Review the function and oracle before running.");
    } catch (e) {
      status(e.message);
    }
  };
  dialog.addEventListener("cancel", () => stop());
  dialog.addEventListener(
    "close",
    () => {
      stop();
      dialog.remove();
    },
    { once: true },
  );
  dialog.addEventListener("click", async (e) => {
    const action = e.target.closest("[data-ce]")?.dataset.ce;
    if (!action) return;
    if (action === "close") {
      dialog.close();
      return;
    }
    if (action === "stop") {
      stop();
      return;
    }
    if (action === "export") {
      download(
        JSON.stringify(
          {
            version: 1,
            aiCalls,
            reports,
            disclaimer:
              "Re-run with the same runtime, code, input and approved specification. Imported approval is not trusted.",
          },
          null,
          2,
        ),
        "ytmind-counterexample-replay.json",
        "application/json",
      );
      return;
    }
    if (action === "markdown") {
      download(
        reports.map((r) => r.answer).join("\n\n---\n\n"),
        "ytmind-counterexamples.md",
      );
      return;
    }
    if (busy) return;
    const runEpoch = ++epoch;
    setBusy(true);
    try {
      if (action === "extract") {
        status("Reading captured code…");
        const out = await api("CODE", { videoId: session.id });
        const snippets = out.structure.snippets.filter(
          (x) => x.language === "python",
        );
        if (!snippets.length)
          throw new Error(
            "No verbatim Python code was retained. Capture a clearer code frame or import a .py file.",
          );
        $("#ce-snippets").innerHTML = snippets
          .map(
            (x, i) =>
              `<button class="secondary" data-snippet="${i}">${esc(x.fileName)} · ${esc(x.source.startTime)}s</button>`,
          )
          .join("");
        $("#ce-snippets").onclick = (event) => {
          const b = event.target.closest("[data-snippet]");
          if (!b) return;
          const x = snippets[Number(b.dataset.snippet)];
          $("#ce-code").value = x.code;
          $("#ce-function").value =
            x.code.match(/def\s+([A-Za-z]\w*)\s*\(/)?.[1] || "solve";
          provenance = {
            kind: "source",
            label: `${session.title} · ${x.source.startTime}s`,
            sourceId: x.source.id,
            exactCode: x.code,
            videoId: session.id,
            startTime: x.source.startTime,
          };
          gate.clear();
          $("#ce-approve").checked = false;
          status(
            "Exact captured code loaded. OCR can still contain errors; review before running.",
          );
        };
        status("Choose a captured Python snippet.");
        return;
      }
      const exp = experiment();
      if (action === "propose" || action === "repair") {
        status(
          action === "repair"
            ? "Preparing an unverified repair candidate…"
            : "Proposing edge cases…",
        );
        const proposal = await api("CE_PROPOSE", {
          request: {
            code: exp.code,
            source: (session?.transcript || [])
              .slice(0, 100)
              .map((x) => x.text)
              .join("\n")
              .slice(0, 12000),
            feedback: reports.at(-1)?.trace.slice(-8) || [],
            repair: action === "repair",
          },
        });
        aiCalls++;
        if (epoch !== runEpoch) return;
        proposed = proposal.cases;
        $("#ce-proposal").innerHTML =
          `<h3>Unverified agent proposal</h3><p>${esc(proposal.claim)}</p><p>${esc(proposal.reason)}</p><pre>${esc(JSON.stringify(proposal.cases, null, 2))}</pre>${proposal.repair ? `<h4>Candidate repair · not tested</h4><pre>${esc(proposal.repair)}</pre><button class="secondary" id="ce-use-repair">Review and test this candidate</button>` : ""}<button class="secondary" id="ce-use-cases">Review these input cases</button>`;
        $("#ce-use-cases").onclick = () => {
          $("#ce-cases").value = JSON.stringify(proposal.cases, null, 2);
          gate.clear();
          $("#ce-approve").checked = false;
          status(
            "Proposed inputs loaded. Review expected values before approval.",
          );
        };
        if (proposal.repair)
          $("#ce-use-repair").onclick = () => {
            $("#ce-code").value = proposal.repair;
            provenance = {
              kind: "user",
              label:
                "AI-proposed repair, explicitly selected by user; not original video code",
            };
            gate.clear();
            $("#ce-approve").checked = false;
            status(
              "Repair loaded for review. Re-run it; existing failures alone are not an independent regression suite.",
            );
          };
        status(`Proposal ready. No code was executed. Sensitive-pattern redactions: ${proposal.redactions || 0}.`);
        return;
      }
      const approved = $("#ce-approve").checked;
      if (exp.oracle !== "none" && !approved)
        throw new Error(
          "Review the expected behavior and tick the approval box, or choose observation-only mode.",
        );
      if (approved) await gate.approve(exp);
      controller = new AbortController();
      status("Starting local Python…");
      const strategies =
        action === "compare"
          ? ["boundary", "random", "adaptive", "metamorphic"]
          : [$("#ce-strategy").value];
      for (const strategy of strategies) {
        if (epoch !== runEpoch) throw new Error("cancelled");
        let refineCalls = 0;
        const refine = async (feedback) => {
          if (refineCalls >= 2) return [];
          refineCalls++;
          status("Using execution feedback to propose the next inputs…");
          const response = await Promise.race([
            api("CE_PROPOSE", { request: { code: exp.code, feedback } }),
            new Promise((_, reject) =>
              controller.signal.addEventListener(
                "abort",
                () => reject(new Error("cancelled")),
                { once: true },
              ),
            ),
          ]);
          aiCalls++;
          return response.cases;
        };
        if (strategy === "llm" && !proposed.length) proposed = await refine([]);
        const options = {
          runner,
          approved: await gate.accepts(exp),
          strategy,
          proposed,
          signal: controller.signal,
          onProgress: ({ executions, budget }) =>
            status(
              `${strategy}: ${executions}/${budget} executions. Searching, shrinking and replaying…`,
            ),
          refine:
            action !== "compare" && $("#ce-ai-refine").checked
              ? refine
              : undefined,
        };
        const r =
          strategy === "mutation"
            ? await runMutationAudit(exp, options)
            : await runSearch(exp, options);
        r.aiCalls = refineCalls;
        reports.push(r);
        renderReports();
        if (session) {
          try {
            await api("CE_SAVE", {
              videoId: session.id,
              sourceKind: session.captionStatus === "page" ? "page" : "video",
              report: r,
            });
            status("Investigation saved in this video's history.");
          } catch (e) {
            status(
              `Report ready; history save failed: ${e.message}. Export the replay bundle.`,
            );
          }
        }
      }
      status(
        `Finished ${strategies.length} investigation(s). Results are available below${session ? " and saved in history" : "; export to keep them"}.`,
      );
    } catch (error) {
      status(
        error.message === "cancelled"
          ? "Stopped. Completed reports remain available."
          : error.message,
      );
    } finally {
      setBusy(false);
      renderReports();
    }
  });
  return dialog;
}
