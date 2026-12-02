/** Persistent per-run execution journal. Commits snapshots before UI publication.
 * Stores metadata and final text, excluding heavyweight captured image artifacts.
 * IndexedDB failures reject the operation so execution cannot silently lose history.
 */
export class RunJournal {
  async database() {
    if (!this.connection)
      this.connection = new Promise((resolve, reject) => {
        const request = indexedDB.open("ytmind-run-journal", 1);
        request.onupgradeneeded = () => {
          const store = request.result.createObjectStore("runs", {
            keyPath: "runId",
          });
          store.createIndex("videoId", "videoId");
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    return this.connection;
  }
  async transaction(operation) {
    const db = await this.database();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction("runs", "readwrite");
      let result;
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = transaction.onabort = () =>
        reject(
          transaction.error || new Error("Run journal transaction aborted"),
        );
      operation(transaction.objectStore("runs"), (value) => {
        result = value;
      });
    });
  }
  async create(videoId, mode) {
    const runId = crypto.randomUUID();
    await this.transaction((store) =>
      store.add({
        runId,
        videoId,
        mode,
        status: "running",
        updatedAt: Date.now(),
        events: [],
      }),
    );
    return runId;
  }
  async append(runId, state) {
    return this.transaction((store, done) => {
      const request = store.get(runId);
      request.onsuccess = () => {
        const record = request.result;
        if (!record) {
          store.transaction.abort();
          return;
        }
        const event = {
          sequence: record.events.length + 1,
          at: Date.now(),
          stage: state.stage,
          status: state.status,
          detail: state.detail,
        };
        record.events.push(event);
        record.status = state.status;
        record.updatedAt = event.at;
        record.snapshot = {
          ...state,
          frames: [],
          output: state.output ? { ...state.output, scenes: [] } : undefined,
        };
        store.put(record);
        done(event);
      };
    });
  }
  async latest(videoId) {
    return this.transaction((store, done) => {
      const request = store.index("videoId").getAll(videoId);
      request.onsuccess = () =>
        done(request.result.sort((a, b) => b.updatedAt - a.updatedAt)[0]);
    });
  }
}
