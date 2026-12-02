export const videoTasks = {
  summarize: {
    label: "Summarize",
    instruction: "Summarize the main ideas and qualifications.",
  },
  facts: {
    label: "Fact-check",
    instruction:
      "Assess each claim against the external excerpts. Distinguish supported, contradicted and unresolved claims. Cite the external page URLs and video timestamps. Never treat missing evidence as a contradiction.",
    lookup: true,
  },
  insights: {
    label: "Extract insights",
    instruction:
      "Extract significant insights and distinguish observations from inferences.",
  },
  scenes: { label: "Detect scenes", local: true },
  translate: {
    label: "Translate",
    instruction:
      "Translate the supplied transcript into the requested language. Preserve timestamps and uncertain wording.",
    language: true,
  },
  notes: {
    label: "Generate notes",
    instruction:
      "Write study notes with concepts, explanations and open questions.",
  },
};
