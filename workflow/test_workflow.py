"""Regression checks for persistence, routing, evidence boundaries and HTTP replay."""
import asyncio
import os
import tempfile
import unittest
from unittest.mock import patch

from workflow.store import RunStore
from workflow.engine import Engine, route, verdict, validated_mentions
from workflow.knowledge import chunks, storyboard_manifest, WikimediaAccessError, check_wikimedia_response, wikimedia_headers, Models
from workflow.evaluate import edit_distance, evaluate


class StoreTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.store = RunStore(self.directory.name)
        self.request = {"videoId": "abcdefghijk", "mode": "summary", "transcript": [{"text": "source", "startTime": 0}]}
        self.id, _ = self.store.create(self.request, "key")

    def tearDown(self):
        self.store.db.close()
        self.directory.cleanup()

    def test_idempotency_and_conflict(self):
        self.assertEqual(self.store.create(self.request, "key"), (self.id, False))
        with self.assertRaises(ValueError):
            self.store.create({**self.request, "mode": "chat"}, "key")

    def test_restart_preserves_artifacts_and_marks_interruption(self):
        self.store.status(self.id, "running")
        self.store.checkpoint(self.id, "video", {"evidence": [1]})
        self.store.db.close()
        self.store = RunStore(self.directory.name)
        self.store.recover()
        record = self.store.get(self.id)
        self.assertEqual(record["status"], "interrupted")
        self.assertEqual(record["artifacts"]["video"]["evidence"], [1])

    def test_event_replay_sequence_and_cascade_delete(self):
        for i in range(4):
            self.store.event(self.id, "stage.progress", str(i))
        self.assertEqual([e["sequence"] for e in self.store.events(self.id, 2)], [3, 4])
        self.store.delete(self.id)
        self.assertEqual(self.store.events(self.id), [])

    def test_transactions_handle_parallel_events(self):
        import concurrent.futures
        with concurrent.futures.ThreadPoolExecutor(4) as pool:
            list(pool.map(lambda i: self.store.event(self.id, "test", str(i)), range(20)))
        self.assertEqual([e["sequence"] for e in self.store.events(self.id)], list(range(1, 21)))


class EvidenceTests(unittest.TestCase):
    def test_idle_models_release_weights_and_recent_models_remain_available(self):
        with tempfile.TemporaryDirectory() as directory:
            models = Models(directory)
            models.embedder = object()
            self.assertFalse(models.release_if_idle())
            models.last_used = 0
            self.assertTrue(models.release_if_idle())
            self.assertIsNone(models.embedder)

    def test_wikimedia_access_denial_is_actionable(self):
        import httpx
        response = httpx.Response(403, request=httpx.Request("GET", "https://en.wikipedia.org/w/api.php"))
        with self.assertRaisesRegex(WikimediaAccessError, "HTTP 403"):
            check_wikimedia_response(response)
        headers = wikimedia_headers({"userAgent": "YTMind/4.0 (operator@example.test)", "token": "fixture-token"})
        self.assertEqual(headers["Authorization"], "Bearer fixture-token")
        self.assertIn("operator@example.test", headers["User-Agent"])
        self.assertIn("github.com/malikmajid161/YtMind", wikimedia_headers()["User-Agent"])

    def test_wikimedia_http_200_api_errors_are_not_empty_successes(self):
        import httpx
        response = httpx.Response(200, json={"error": {"code": "maxlag"}}, request=httpx.Request("GET", "https://www.wikidata.org/w/api.php"))
        with self.assertRaisesRegex(WikimediaAccessError, "maxlag"):
            check_wikimedia_response(response)

    def test_routes_cover_specialists_and_roman_urdu(self):
        self.assertIn("entities", route("chat", "ye kaun hai"))
        self.assertIn("claims", route("chat", "is this true"))
        self.assertIn("related", route("chat", "compare discussions"))
        self.assertEqual(len(route("full")), 6)
        self.assertEqual(route("summary"), ["video", "response"])

    def test_claim_missing_evidence_stays_insufficient(self):
        self.assertEqual(verdict([]), "INSUFFICIENT_EVIDENCE")
        self.assertEqual(verdict([{"neutral": .99}]), "INSUFFICIENT_EVIDENCE")
        self.assertEqual(verdict([{"entailment": .9}, {"contradiction": .95}]), "DISPUTED")

    def test_forged_quotes_rejected(self):
        evidence = chunks("abcdefghijk", [{"startTime": 3, "text": "Ada wrote this."}])
        valid = {"name": "Ada", "quote": "Ada wrote this.", "evidenceId": evidence[0]["evidenceId"]}
        self.assertEqual(len(validated_mentions([valid], evidence)), 1)
        self.assertEqual(validated_mentions([{**valid, "quote": "invented"}], evidence), [])

    def test_storyboard_mapping_and_origin_boundary(self):
        spec = "https://i.ytimg.com/sb/id/storyboard3_L$L/$N.jpg|160#90#100#5#5#1000#M$M#signature"
        sheets = storyboard_manifest(spec, 100)
        tiles = [tile for sheet in sheets for tile in sheet["tiles"]]
        self.assertEqual(len(tiles), 48)
        self.assertEqual(tiles[0]["timestamp"], 0)
        self.assertEqual(tiles[-1]["timestamp"], 99)
        self.assertEqual(storyboard_manifest(spec.replace("i.ytimg.com", "127.0.0.1"), 100), [])

    def test_evaluation_reports_missing_metrics_honestly(self):
        self.assertEqual(edit_distance("a b c".split(), "a c".split()), 1)
        result = evaluate([{"ytmind": {"citationSupport": [True, False]}}], "ytmind")
        self.assertEqual(result["unsupportedCitationRate"], .5)
        self.assertIsNone(result["claimAccuracy"])


class EngineTests(unittest.IsolatedAsyncioTestCase):
    async def test_real_graph_resumes_completed_stage(self):
        with tempfile.TemporaryDirectory() as directory:
            store = RunStore(directory)
            run, _ = store.create({"videoId": "abcdefghijk", "mode": "summary", "transcript": [{"text": "A prism splits light.", "startTime": 3}]}, "engine")
            engine = Engine(store, None)
            async def complete(*args, **kwargs):
                return "A prism splits light [E1]."
            engine.complete = complete
            await engine.execute(run)
            self.assertEqual(store.get(run)["status"], "completed")
            store.status(run, "interrupted")
            await engine.execute(run)
            events = store.events(run)
            self.assertEqual(len([e for e in events if e.get("cached")]), 2)
            store.db.close()

    async def test_provider_sse_deltas_are_persisted_and_reassembled(self):
        import httpx
        with tempfile.TemporaryDirectory() as directory:
            store = RunStore(directory)
            run, _ = store.create({"videoId": "abcdefghijk", "mode": "summary"}, "provider-stream")
            engine = Engine(store, None)
            engine.credentials["groq"] = "fixture-only"
            def provider(request):
                self.assertEqual(request.url.host, "api.groq.com")
                return httpx.Response(200, text='data: {"choices":[{"delta":{"content":"Prism "}}]}\n\ndata: {"choices":[{"delta":{"content":"[E1]"}}]}\n\ndata: [DONE]\n\n')
            original = httpx.AsyncClient
            with patch("workflow.engine.httpx.AsyncClient", side_effect=lambda **options: original(transport=httpx.MockTransport(provider), **options)):
                answer = await engine.complete(run, "Answer", {"text": "source"}, stream=True)
            self.assertEqual(answer, "Prism [E1]")
            self.assertEqual("".join(e["text"] for e in store.events(run) if e["type"] == "answer.delta"), answer)
            store.db.close()


class GatewayTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.directory = tempfile.TemporaryDirectory()
        cls.environment = patch.dict(os.environ, {"YTMIND_WORKFLOW_DATA": cls.directory.name, "YTMIND_EXTENSION_ID": "a" * 32})
        cls.environment.start()
        from workflow import server
        cls.server = server

    @classmethod
    def tearDownClass(cls):
        cls.server.store.db.close()
        cls.environment.stop()
        cls.directory.cleanup()

    def test_gateway_auth_origin_and_payload_validation(self):
        from fastapi.testclient import TestClient
        with TestClient(self.server.app) as client:
            self.assertEqual(client.get("/runs").status_code, 403)
            extension = {"X-YTMind-Extension": "a" * 32}
            self.assertEqual(client.get("/runs", headers=extension).status_code, 401)
            token = client.post("/session", headers=extension).json()["token"]
            headers = {**extension, "Authorization": "Bearer " + token}
            self.assertEqual(client.get("/runs", headers=headers).status_code, 200)
            self.assertEqual(client.get("/runs", headers={**headers, "Origin": "https://evil.example"}).status_code, 403)
            self.assertEqual(client.post("/runs", headers=headers, json={"videoId": "invalid"}).status_code, 422)
            self.assertEqual(client.post("/credentials", headers=headers, json={"groq": "x" * 501}).status_code, 400)

    def test_public_service_entry_and_invalid_visual_inputs(self):
        from fastapi.testclient import TestClient
        with TestClient(self.server.app) as client:
            self.assertEqual(client.get("/").status_code, 200)
            self.assertIn("YTMind local service is running", client.get("/").text)
            self.assertEqual(client.get("/favicon.ico").status_code, 204)
            headers = {"X-YTMind-Extension": "a" * 32, "Authorization": "Bearer " + self.server.token}
            self.assertEqual(client.post("/storyboards", headers=headers, json={"duration": None}).status_code, 422)
            self.assertEqual(client.post("/visual-text", headers=headers, json={"image": "invalid", "timestamp": "bad"}).status_code, 422)

    def test_full_queue_preserves_idempotent_replays_without_new_records(self):
        import uuid
        from fastapi.testclient import TestClient
        with TestClient(self.server.app) as client:
            key = str(uuid.uuid4())
            headers = {"X-YTMind-Extension": "a" * 32, "Authorization": "Bearer " + self.server.token, "Idempotency-Key": key}
            source = {"videoId": "abcdefghijk", "mode": "summary", "fetchCaptions": False}
            with patch.object(self.server.engine, "start"):
                initial = client.post("/runs", headers=headers, json=source)
            self.assertEqual(initial.status_code, 200)
            with patch.object(self.server.engine, "tasks", {str(i): None for i in range(8)}):
                replay = client.post("/runs", headers=headers, json=source)
                self.assertEqual(replay.status_code, 200)
                self.assertFalse(replay.json()["created"])
                self.assertEqual(replay.json()["runId"], initial.json()["runId"])
                before = len(self.server.store.list(limit=100))
                refused = client.post("/runs", headers={**headers, "Idempotency-Key": str(uuid.uuid4())}, json=source)
                self.assertEqual(refused.status_code, 429)
                self.assertEqual(len(self.server.store.list(limit=100)), before)

    def test_disabling_cloud_access_cancels_backend_work_and_blocks_resume(self):
        import uuid
        from fastapi.testclient import TestClient
        async def waiting_provider(*args, **kwargs):
            await asyncio.sleep(60)
        with TestClient(self.server.app) as client:
            headers = {"X-YTMind-Extension": "a" * 32, "Authorization": "Bearer " + self.server.token, "Idempotency-Key": str(uuid.uuid4())}
            with patch.object(self.server.engine, "complete", new=waiting_provider):
                created = client.post("/runs", headers=headers, json={"videoId": "abcdefghijk", "mode": "summary", "transcript": [{"text": "A prism separates light.", "startTime": 3}]}).json()
                stopped = client.post("/access", headers=headers, json={"youtube": True, "cloud": False})
                self.assertEqual(stopped.status_code, 200)
                self.assertEqual(client.get("/runs/" + created["runId"], headers=headers).json()["status"], "cancelled")
                self.assertEqual(client.post("/runs/" + created["runId"] + "/resume", headers=headers).status_code, 403)
                restored = client.post("/access", headers=headers, json={"youtube": True, "cloud": True})
                self.assertEqual(restored.status_code, 200)

    def test_sse_replays_after_last_event_id(self):
        from fastapi.testclient import TestClient
        with TestClient(self.server.app) as client:
            run, _ = self.server.store.create({"videoId": "abcdefghijk", "mode": "summary"}, "sse")
            self.server.store.event(run, "run.created", "created")
            self.server.store.event(run, "run.completed", "done")
            self.server.store.status(run, "completed")
            headers = {"X-YTMind-Extension": "a" * 32, "Authorization": "Bearer " + self.server.token, "Last-Event-ID": "1"}
            response = client.get(f"/runs/{run}/events", headers=headers)
            self.assertIn("id: 2", response.text)
            self.assertNotIn("id: 1", response.text)


class MCPTests(unittest.IsolatedAsyncioTestCase):
    async def test_stdio_tools_and_scope_enforcement(self):
        import sys
        from mcp import ClientSession, StdioServerParameters
        from mcp.client.stdio import stdio_client
        with tempfile.TemporaryDirectory() as directory:
            parameters = StdioServerParameters(command=sys.executable,
                args=["-m", "workflow.mcp_server"],
                env={**os.environ, "YTMIND_WORKFLOW_DATA": directory, "YTMIND_MCP_SCOPES": "library"})
            async with stdio_client(parameters) as (reader, writer):
                async with ClientSession(reader, writer) as session:
                    await session.initialize()
                    tools = await session.list_tools()
                    self.assertEqual(len(tools.tools), 6)
                    allowed = await session.call_tool("search_saved_videos", {"query": ""})
                    self.assertFalse(allowed.isError)
                    denied = await session.call_tool("get_transcript", {"video_id": "abcdefghijk"})
                    self.assertTrue(denied.isError)


if __name__ == "__main__":
    unittest.main()
