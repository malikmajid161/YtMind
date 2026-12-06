import { WorkflowClient } from "./workflow-client.js";

export const LOCAL_GROQ = "ytmind:local-groq";
const client = new WorkflowClient();

export function groqRequest(operation, key, options, fetcher) {
  if (key === LOCAL_GROQ)
    return client.request(`/provider/groq/${operation}`, {
      method: options.method,
      signal: options.signal,
      headers: options.headers,
      rawBody: options.body,
      acceptProviderError: true,
    });
  const paths = { models: "models", chat: "chat/completions", audio: "audio/transcriptions" };
  return fetcher(`https://api.groq.com/openai/v1/${paths[operation]}`, {
    ...options,
    headers: { ...options.headers, Authorization: `Bearer ${key}` },
  });
}
