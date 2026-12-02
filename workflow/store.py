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

    def checkpoint(self, run_id, agent, artifact):
        with self.lock, self.db:
            artifacts = self.get(run_id)["artifacts"]
            artifacts[agent] = artifact
            self.db.execute("UPDATE runs SET artifacts=?,updated=? WHERE id=?",
                            (json.dumps(artifacts, ensure_ascii=False), time.time(), run_id))

    def list(self, video=None, limit=30):
        with self.lock:
            rows = self.db.execute(
                "SELECT id,video,status,updated FROM runs WHERE (? IS NULL OR video=?) ORDER BY updated DESC LIMIT ?",
                (video, video, min(limit, 100)))
            return [dict(row) for row in rows]

    def recover(self):
        with self.lock, self.db:
            self.db.execute("UPDATE runs SET status='interrupted' WHERE status IN ('running','queued')")

    def delete(self, run_id):
        with self.lock, self.db:
            self.db.execute("DELETE FROM runs WHERE id=?", (run_id,))

    def purge(self, days=7):
        with self.lock, self.db:
            self.db.execute("DELETE FROM runs WHERE status='cancelled' AND updated<?", (time.time() - days * 86400,))


def evidence_id(video, kind, start, text):
    return hashlib.sha256(f"{video}|{kind}|{start}|{text}".encode()).hexdigest()[:24]
