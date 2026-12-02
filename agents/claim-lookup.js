export async function lookupClaims(queries, signal, fetcher = fetch) {
  return await Promise.all(
    queries.map(async (query) => {
      const endpoint = new URL("https://en.wikipedia.org/w/api.php");
      endpoint.search = new URLSearchParams({
        action: "query",
        format: "json",
        generator: "search",
        gsrlimit: "2",
        gsrsearch: query.slice(0, 120),
        prop: "extracts|info",
        exintro: "1",
        explaintext: "1",
        exchars: "600",
        inprop: "url",
      });
      try {
        const response = await fetcher(endpoint, {
          credentials: "omit",
          signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
        });
        if (!response.ok) return { query, status: "unavailable", pages: [] };
        const data = await response.json();
        return {
          query,
          status: "searched",
          pages: Object.values(data.query?.pages || {}).map(
            ({ title, fullurl, extract }) => ({
              title,
              url: fullurl,
              excerpt: extract,
            }),
          ),
        };
      } catch {
        signal.throwIfAborted();
        return { query, status: "unavailable", pages: [] };
      }
    }),
  );
}
