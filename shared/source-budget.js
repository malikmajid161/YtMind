// Reduce only the evidence supplied to one generation attempt. Saved sources stay intact.
export function reduceEvidence(evidence, query = "", mode = "chat") {
  if (evidence.length > 1) {
    const count = Math.max(1, Math.floor(evidence.length / 2));
    if (
      [
        "notes",
        "actions",
        "speaking",
        "quiz",
        "flashcards",
        "research",
      ].includes(mode) ||
      /overview|summari[sz]e|main idea/i.test(query)
    ) {
      return Array.from(
        { length: count },
        (_, i) =>
          evidence[
            count === 1
              ? Math.floor(evidence.length / 2)
              : Math.round((i * (evidence.length - 1)) / (count - 1))
          ],
      );
    }
    return evidence.slice(0, count); // Input is already ranked by application retrieval.
  }
  const item = evidence[0];
  if (!item || item.text.length <= 800) return null;
  const size = Math.max(800, Math.floor(item.text.length / 2));
  const terms = (
    String(query)
      .toLowerCase()
      .match(/[\p{L}\p{N}_]{3,}/gu) || []
  ).filter(
    (t) =>
      ![
        "what",
        "does",
        "this",
        "that",
        "explain",
        "about",
        "which",
        "where",
        "with",
        "from",
        "have",
        "please",
        "video",
      ].includes(t),
  );
  const lower = item.text.toLowerCase();
  const hit = terms
    .map((t) => lower.indexOf(t))
    .filter((n) => n >= 0)
    .sort((a, b) => a - b)[0];
  let start = Number.isFinite(hit)
    ? Math.max(0, Math.min(item.text.length - size, hit - Math.floor(size / 4)))
    : 0;
  // Avoid splitting UTF-16 surrogate pairs at the excerpt boundaries.
  if (start > 0 && /[\uDC00-\uDFFF]/.test(item.text[start])) start--;
  let end = Math.min(item.text.length, start + size);
  if (end < item.text.length && /[\uDC00-\uDFFF]/.test(item.text[end])) end--;
  return [
    {
      ...item,
      text: item.text.slice(start, end),
      sourceExcerpt: {
        start: (item.sourceExcerpt?.start || 0) + start,
        end: (item.sourceExcerpt?.start || 0) + end,
        total: item.sourceExcerpt?.total || item.text.length,
      },
    },
  ];
}
export function coverageNote(original, selected) {
  const partial = selected.some((e) => e.sourceExcerpt);
  return `> Source coverage: the provider size limit required ${selected.length} of ${original.length} source excerpts${partial ? ", including shortened text" : ""}. This answer covers only the supplied selection; the saved source is unchanged.`;
}
