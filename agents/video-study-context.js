import { chunks, retrieve, time } from "../shared/core.js";
import { pageEvidence } from "../shared/page-source.js";

export function videoStudyEvidence(session, frames) {
  const transcript = session.transcript || [];
  const spoken = transcript.flatMap((segment, index) =>
    chunks({ ...session, transcript: [segment] }).map((chunk, part) => ({
      ...chunk,
      id: `${session.id}:study-caption:${session.transcriptVersion || session.createdAt || 0}:${index}:${part}`,
    })),
  );
  const screen = chunks({ ...session, transcript: [] }, frames);
  for (const frame of frames) {
    if (!frame.visual?.label || !Number.isFinite(frame.timestamp)) continue;
    screen.push({
      id: `${session.id}:vision:${frame.id || frame.timestamp}`,
      videoId: session.id,
      title: session.title,
      startTime: frame.timestamp,
      kind: "visual",
      role: session.audioPrimary ? "artwork" : "screen evidence",
      text: [frame.visual.label, frame.visual.summary]
        .filter(Boolean)
        .join(". ")
        .slice(0, 500),
    });
  }
  return [...spoken, ...screen].sort((a, b) => a.startTime - b.startTime);
}

export function selectStudyEvidence(all, query) {
  const select = (items, budget) =>
    (query ? retrieve(items, query, "chat", budget) : []).concat(
      retrieve(items, "", "quiz", budget),
    );
  const spoken = all.filter((e) => e.kind === "caption");
  const screen = all.filter((e) => e.kind !== "caption");
  const take = (items, budget) => {
    let remaining = budget;
    const seen = new Set();
    return select(items, budget).filter((item) => {
      if (seen.has(item.id) || item.text.length > remaining) return false;
      seen.add(item.id);
      remaining -= item.text.length;
      return true;
    });
  };
  return [
    ...take(spoken, screen.length ? 9500 : 14000),
    ...take(screen, spoken.length ? 4500 : 14000),
  ].sort((a, b) => a.startTime - b.startTime);
}

export async function relatedStudyContext(store, session, query, web) {
  if (!session) return {};
  const topic = query.trim() || session.title || "";
  const videos = (await store.read("sessions")).filter(
    (s) => s.id !== session.id,
  );
  const ranking = retrieve(
    videos.flatMap((s) => chunks(s)),
    topic,
    "research",
    3600,
  );
  const pages = web ? await store.read("pages") : [];
  const articles = retrieve(
    pages.flatMap((p) => pageEvidence({ ...p, activities: [] })),
    topic,
    "chat",
    2400,
  );
  return {
    related_past_videos: ranking
      .slice(0, 3)
      .map((e) => ({
        title: e.title,
        timestamp: time(e.startTime),
        text: e.text.slice(0, 500),
      })),
    saved_articles_on_topic: articles
      .slice(0, 3)
      .map((e) => ({ title: e.title, url: e.url, text: e.text.slice(0, 500) })),
    user_notes: session.personalNotes?.trim()
      ? [session.personalNotes.trim().slice(0, 1500)]
      : [],
  };
}

export function buildStudyRequest(evidence, supplemental, question, task) {
  const asReference = (item, index) => ({
    reference: `[E${index + 1}]`,
    timestamp: time(item.startTime),
    kind: item.kind,
    role: item.role,
    text: item.text,
  });
  const references = evidence.map(asReference);
  return JSON.stringify({
    task,
    context: {
      relevant_transcript_chunks: references.filter(
        (item) => item.kind === "caption",
      ),
      relevant_frame_descriptions: references.filter(
        (item) => item.kind !== "caption",
      ),
      related_past_videos: supplemental.related_past_videos || [],
      saved_articles_on_topic: supplemental.saved_articles_on_topic || [],
      user_notes: supplemental.user_notes || [],
    },
    question,
  });
}
