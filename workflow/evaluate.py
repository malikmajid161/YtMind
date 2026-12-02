"""Evaluate annotated YTMind/baseline observations without inventing ground truth.

Input JSON contains datasets metadata and cases. Each case may include reference
and hypothesis transcripts, entity ID sets, claim labels, retrieval relevance,
citation-support labels, latency and measured provider cost for both systems.
"""
import argparse
import json
import statistics
from pathlib import Path


def edit_distance(reference, hypothesis):
    previous = list(range(len(hypothesis) + 1))
    for i, word in enumerate(reference, 1):
        current = [i]
        for j, candidate in enumerate(hypothesis, 1):
            current.append(min(current[-1] + 1, previous[j] + 1, previous[j - 1] + (word != candidate)))
        previous = current
    return previous[-1]


def evaluate(cases, system):
    words = errors = entity_tp = entity_found = entity_total = claim_correct = claim_total = 0
    citation_total = unsupported = 0
    precision, latency, first_token, cost = [], [], [], []
    confusion = {}
    for case in cases:
        prediction = case.get(system)
        if prediction is None:
            continue
        if "referenceTranscript" in case and "transcript" in prediction:
            reference = case["referenceTranscript"].split()
            words += len(reference)
            errors += edit_distance(reference, prediction["transcript"].split())
        if "entities" in case and "entities" in prediction:
            expected, found = set(case["entities"]), set(prediction["entities"])
            entity_tp += len(expected & found)
            entity_found += len(found)
            entity_total += len(expected)
        if "claims" in case and "claims" in prediction:
            for key, expected in case["claims"].items():
                observed = prediction["claims"].get(key, "MISSING")
                claim_correct += expected == observed
                claim_total += 1
                pair = f"{expected} -> {observed}"
                confusion[pair] = confusion.get(pair, 0) + 1
        if "relevantEvidenceIds" in case and "retrievedEvidenceIds" in prediction:
            top = prediction["retrievedEvidenceIds"][:5]
            precision.append(sum(i in case["relevantEvidenceIds"] for i in top) / 5)
        if "citationSupport" in prediction:
            labels = prediction["citationSupport"]
            if any(type(label) is not bool for label in labels):
                raise ValueError("citationSupport must contain human-annotated boolean labels")
            citation_total += len(labels)
            unsupported += sum(not label for label in labels)
        for key, target in [("latencyMs", latency), ("firstTokenMs", first_token), ("costUSD", cost)]:
            if key in prediction:
                if prediction[key] < 0:
                    raise ValueError("Timing and cost measurements must be nonnegative")
                target.append(prediction[key])
    ratio = lambda a, b: a / b if b else None
    mean = lambda values: statistics.mean(values) if values else None
    return {"wordErrorRate": ratio(errors, words), "entityPrecision": ratio(entity_tp, entity_found),
            "entityRecall": ratio(entity_tp, entity_total), "claimAccuracy": ratio(claim_correct, claim_total),
            "claimConfusion": confusion, "retrievalPrecisionAt5": mean(precision),
            "unsupportedCitationRate": ratio(unsupported, citation_total), "meanLatencyMs": mean(latency),
            "meanFirstTokenMs": mean(first_token), "meanCostUSD": mean(cost),
            "sampleCounts": {"referenceWords": words, "claims": claim_total, "citations": citation_total, "retrievalQueries": len(precision)}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("annotations", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    source = json.loads(args.annotations.read_text(encoding="utf-8"))
    if not source.get("dataset") or not source.get("annotationProtocol"):
        raise ValueError("Dataset identity and annotationProtocol are required")
    ids = [case["id"] for case in source["cases"]]
    if len(ids) != len(set(ids)):
        raise ValueError("Duplicate evaluation case IDs")
    report = {"dataset": source["dataset"], "annotationProtocol": source["annotationProtocol"],
              "caseCount": len(ids), "ytmind": evaluate(source["cases"], "ytmind"),
              "baseline": evaluate(source["cases"], "baseline"),
              "limitations": "Missing measurements remain null. Citation support requires human labels. These results do not establish performance outside the supplied dataset."}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Evaluated {len(ids)} annotated cases -> {args.output}")


if __name__ == "__main__":
    main()
