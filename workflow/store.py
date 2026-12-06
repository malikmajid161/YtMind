"""Transactional run/event storage. SQLite owns replay and restart checkpoints."""
import hashlib
import json
import sqlite3
import threading
import time
import uuid
from pathlib import Path


class CapacityError(ValueError):
    """A new run cannot be admitted without exceeding the execution budget."""


class RunStore:
    def __init__(self, root):
        Path(root).mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        self.db = sqlite3.connect(Path(root) / "runs.sqlite", check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.db.executescript("""
            PRAGMA journal_mode=WAL;
            PRAGMA foreign_keys=ON;
            CREATE TABLE IF NOT EXISTS runs (
                id TEXT PRIMARY KEY, video TEXT NOT NULL, status TEXT NOT NULL,
                updated REAL NOT NULL, request TEXT NOT NULL, artifacts TEXT NOT NULL,
                idempotency TEXT UNIQUE NOT NULL);
            CREATE TABLE IF NOT EXISTS events (
                run TEXT REFERENCES runs(id) ON DELETE CASCADE, sequence INTEGER,
                payload TEXT NOT NULL, PRIMARY KEY(run,sequence));
            CREATE INDEX IF NOT EXISTS runs_video ON runs(video,updated);
            CREATE TABLE IF NOT EXISTS groq_waits (
                run TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE, retry_at REAL NOT NULL);
            PRAGMA user_version=1;
        """)

    def create(self, request, key, allow_create=True):
        with self.lock, self.db:
            existing = self.db.execute("SELECT * FROM runs WHERE idempotency=?", (key,)).fetchone()
            if existing:
                if json.loads(existing["request"]) != request:
                    raise ValueError("Idempotency key belongs to a different request")
                return existing["id"], False
            if not allow_create:
                raise CapacityError("Workflow queue is full")
            run_id = str(uuid.uuid4())
            self.db.execute("INSERT INTO runs VALUES (?,?,?,?,?,?,?)", (
                run_id, request["videoId"], "queued", time.time(),
                json.dumps(request, ensure_ascii=False), "{}", key))
            return run_id, True

    def get(self, run_id):
        with self.lock:
            row = self.db.execute("SELECT * FROM runs WHERE id=?", (run_id,)).fetchone()
            if row is None:
                raise KeyError(run_id)
            return {**dict(row), "request": json.loads(row["request"]),
                    "artifacts": json.loads(row["artifacts"])}

    def event(self, run_id, kind, detail, **data):
        with self.lock, self.db:
            return self._append_event(run_id, kind, detail, **data)

    def _append_event(self, run_id, kind, detail, **data):
        sequence = self.db.execute("SELECT COALESCE(MAX(sequence),0)+1 FROM events WHERE run=?", (run_id,)).fetchone()[0]
        event = {"sequence": sequence, "at": time.time() * 1000, "type": kind,
                 "detail": detail, **data}
        self.db.execute("INSERT INTO events VALUES (?,?,?)", (run_id, sequence, json.dumps(event, ensure_ascii=False)))
        self.db.execute("UPDATE runs SET updated=? WHERE id=?", (time.time(), run_id))
        return event

    def events(self, run_id, after=0, limit=250):
        with self.lock:
            return [json.loads(row[0]) for row in self.db.execute(
                "SELECT payload FROM events WHERE run=? AND sequence>? ORDER BY sequence LIMIT ?",
                (run_id, after, min(limit, 250)))]

    def status(self, run_id, status):
        with self.lock, self.db:
            self.db.execute("UPDATE runs SET status=?,updated=? WHERE id=?", (status, time.time(), run_id))

    def checkpoint(self, run_id, agent, artifact, event=None):
        with self.lock, self.db:
            artifacts = self.get(run_id)["artifacts"]
            artifacts[agent] = artifact
            self.db.execute("UPDATE runs SET artifacts=?,updated=? WHERE id=?",
                            (json.dumps(artifacts, ensure_ascii=False), time.time(), run_id))
            if event is not None:
                kind, detail, elapsed_ms = event
                self._append_event(run_id, kind, detail, agent=agent,
                                   elapsedMs=elapsed_ms, result=artifact)

    def transition(self, run_id, status, kind, detail, from_statuses=None):
        with self.lock, self.db:
            current = self.db.execute("SELECT status FROM runs WHERE id=?", (run_id,)).fetchone()
            if current is None:
                raise KeyError(run_id)
            if from_statuses is not None and current["status"] not in from_statuses:
                return False
            self.db.execute("UPDATE runs SET status=?,updated=? WHERE id=?", (status, time.time(), run_id))
            self._append_event(run_id, kind, detail, status=status)
            return True

    def defer_groq(self, run_id, retry_at, detail, from_status="running"):
        with self.lock, self.db:
            updated = self.db.execute("UPDATE runs SET status='paused',updated=? WHERE id=? AND status=?",
                                      (time.time(), run_id, from_status))
            if not updated.rowcount:
                return
            self.db.execute("INSERT OR REPLACE INTO groq_waits VALUES (?,?)", (run_id, retry_at))
            self._append_event(run_id, "run.status_changed", detail, status="paused", retryAt=retry_at)

    def groq_retry_at(self, run_id=None):
        with self.lock:
            return self.db.execute(
                """SELECT max(retry_at) FROM groq_waits JOIN runs ON runs.id=groq_waits.run
                   WHERE runs.status='paused' AND (? IS NULL OR runs.id=?)""", (run_id, run_id)
            ).fetchone()[0]

    def latest_event(self, run_id):
        with self.lock:
            row = self.db.execute("SELECT payload FROM events WHERE run=? ORDER BY sequence DESC LIMIT 1",
                                  (run_id,)).fetchone()
            return json.loads(row[0]) if row else {}

    def queue_due_groq(self, limit):
        now = time.time()
        with self.lock, self.db:
            rows = self.db.execute(
                """SELECT run FROM groq_waits JOIN runs ON runs.id=groq_waits.run
                   WHERE runs.status='paused' AND retry_at<=? ORDER BY retry_at LIMIT ?""", (now, limit)
            ).fetchall()
            for (run_id,) in rows:
                self.db.execute("DELETE FROM groq_waits WHERE run=?", (run_id,))
                self.db.execute("UPDATE runs SET status='queued',updated=? WHERE id=?", (now, run_id))
                self._append_event(run_id, "run.status_changed", "Groq cooldown ended; resuming automatically", status="queued")
            return [row[0] for row in rows]

    def retry_stage(self, run_id, agent):
        with self.lock, self.db:
            record = self.get(run_id)
            artifacts = record["artifacts"]
            if record["status"] != "completed" or not artifacts.get(agent, {}).get("error"):
                return False
            artifacts.pop(agent)
            artifacts.pop("response", None)
            self.db.execute("UPDATE runs SET artifacts=?,status='queued',updated=? WHERE id=?",
                            (json.dumps(artifacts, ensure_ascii=False), time.time(), run_id))
            self._append_event(run_id, "run.status_changed",
                               "Specialist retry queued; other checkpoints retained", status="queued")
            return True

    def supply(self, run_id, video_id, source):
        with self.lock, self.db:
            record = self.get(run_id)
            if record["video"] != video_id or record["status"] != "waiting_for_input":
                return False
            request = {**record["request"], **source, "fetchCaptions": False}
            self.db.execute("UPDATE runs SET request=?,status='queued',updated=? WHERE id=?",
                            (json.dumps(request, ensure_ascii=False), time.time(), run_id))
            self._append_event(run_id, "run.status_changed",
                               "Video evidence received; workflow queued", status="queued")
            return True

    def list(self, video=None, limit=30, *, include_chat=False, thread_id=None):
        with self.lock:
            rows = self.db.execute(
                """SELECT id,video,status,updated,request FROM runs
                   WHERE (? IS NULL OR video=?) AND
                         (? IS NULL OR json_extract(request, '$.threadId')=?)
                   ORDER BY updated DESC LIMIT ?""",
                (video, video, thread_id, thread_id, min(limit, 100)))
            results = []
            for row in rows:
                record = dict(row)
                request = json.loads(record.pop("request"))
                if include_chat:
                    record["mode"] = request.get("mode")
                if include_chat and request.get("mode") == "chat":
                    record.update(threadId=request.get("threadId"), question=request.get("question", ""))
                results.append(record)
            return results

    def recover(self):
        with self.lock, self.db:
            rows = self.db.execute("SELECT id FROM runs WHERE status IN ('running','queued')").fetchall()
            for row in rows:
                run_id = row["id"]
                self.db.execute("UPDATE runs SET status='interrupted' WHERE id=?", (run_id,))
                self._append_event(run_id, "run.status_changed",
                                   "Service restarted; completed stages are saved", status="interrupted")

    def delete(self, run_id):
        with self.lock, self.db:
            self.db.execute("DELETE FROM runs WHERE id=?", (run_id,))

    def purge(self, days=7):
        with self.lock, self.db:
            self.db.execute("DELETE FROM runs WHERE status='cancelled' AND updated<?", (time.time() - days * 86400,))


def evidence_id(video, kind, start, text):
    return hashlib.sha256(f"{video}|{kind}|{start}|{text}".encode()).hexdigest()[:24]
