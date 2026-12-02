import test from "node:test";
import assert from "node:assert/strict";
import {
  signedRanks,
  analyzeStudy,
} from "../docs/research/analyze-counterexample-study.mjs";
test("study signed-rank calculation matches exact enumeration and zero/tie conventions", () => {
  assert.equal(signedRanks([1, 2, 3]).p, 0.25);
  assert.equal(signedRanks([0, 0]).p, 1);
  assert.equal(signedRanks([1, -1]).p, 1);
  assert.equal(signedRanks([1, 2, 3]).rankBiserial, 1);
});
test("study analysis rejects missing, duplicate or incomplete participant records", () => {
  assert.throws(() => analyzeStudy([]));
  assert.throws(() =>
    analyzeStudy([
      {
        participant: "x",
        condition: "V",
        pre: 0,
        post: 1,
        studySeconds: 600,
        topic: "one",
        order: 1,
      },
    ]),
  );
});
