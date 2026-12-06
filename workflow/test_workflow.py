"""Regression checks for persistence, routing, evidence boundaries and HTTP replay."""
import asyncio
import os
import tempfile
import unittest
from unittest.mock import patch

from workflow.store import RunStore
from workflow.engine import Engine, GroqCooldown, route, verdict, validated_mentions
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
        self.assertEqual(self.store.events(self.id)[-1]["status"], "interrupted")
        self.assertEqual(record["artifacts"]["video"]["evidence"], [1])

    def test_checkpoint_rolls_back_if_event_write_fails(self):
        with patch.object(self.store, "_append_event", side_effect=RuntimeError("event write failed")):
            with self.assertRaises(RuntimeError):
                self.store.checkpoint(self.id, "video", {"evidence": [1]},
                                      ("stage.completed", "Video complete", 1))
        self.assertEqual(self.store.get(self.id)["artifacts"], {})
        self.assertEqual(self.store.events(self.id), [])

    def test_event_replay_sequence_and_cascade_delete(self):
        for i in range(4):
            self.store.event(self.id, "stage.progress", str(i))
        self.assertEqual([e["sequence"] for e in self.store.events(self.id, 2)], [3, 4])
        self.store.delete(self.id)
        self.assertEqual(self.store.events(self.id), [])

    def test_saved_chat_threads_are_isolated(self):
        first, _ = self.store.create(
            {**self.request, "mode": "chat", "threadId": "a", "question": "First"}, "first")
        self.store.create(
            {**self.request, "mode": "chat", "threadId": "b", "question": "Second"}, "second")
        records = self.store.list(self.request["videoId"], include_chat=True, thread_id="a")
        self.assertEqual([(item["id"], item["question"]) for item in records], [(first, "First")])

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
        self.assertIn("entities", route("chat", "speaker name please"))
        self.assertIn("claims", route("chat", "is this true"))
        self.assertIn("related", route("chat", "compare discussions"))
        self.assertEqual(len(route("full")), 6)
        self.assertEqual(route("interviews"), ["video", "entities", "claims", "related", "response"])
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
    async def test_cooldown_pauses_graph_and_persists_automatic_resume(self):
        import time
        directory = self.enterContext(tempfile.TemporaryDirectory())
        store = RunStore(directory)
        self.addCleanup(store.db.close)
        request = {"videoId": "abcdefghijk", "mode": "full",
                   "transcript": [{"text": "A prism splits light.", "startTime": 0}]}
        run, _ = store.create(request, "cooldown")
        retry_at = time.time() + 120
        engine = Engine(store, None)
        with patch.object(engine, "entities", side_effect=GroqCooldown(retry_at)), \
             patch.object(engine, "claims") as claims:
            await engine.execute(run)
            claims.assert_not_awaited()
        self.assertEqual(store.get(run)["status"], "paused")
        self.assertIn("video", store.get(run)["artifacts"])
        self.assertEqual(store.groq_retry_at(run), retry_at)
        self.assertEqual(Engine(store, None).groq_retry_at, retry_at)
        self.assertEqual(store.queue_due_groq(1), [])
        with patch("workflow.store.time.time", return_value=retry_at + 1):
            self.assertEqual(store.queue_due_groq(1), [run])
        self.assertEqual(store.get(run)["status"], "queued")
        self.assertIsNone(store.groq_retry_at(run))

    async def test_synthesis_uses_compact_findings_and_keeps_original_citations(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        store = RunStore(directory)
        self.addCleanup(store.db.close)
        request = {"videoId": "abcdefghijk", "mode": "full"}
        run, _ = store.create(request, "compact-synthesis")
        engine = Engine(store, None)
        evidence = chunks(request["videoId"], [{"startTime": 10, "text": "A prism splits light. " * 50}])
        artifacts = {"video": {"evidence": evidence, "coverage": {}}, "claims": {"claims": [{
            "claim": "A prism splits light.", "evidenceId": evidence[0]["evidenceId"], "verdict": "supported",
            "evidence": [{"title": "Prism", "url": "https://example.com/prism", "text": "Reference " * 500}],
        }]}}
        with patch.object(engine, "complete", return_value="A prism splits light [E1].") as complete:
            result = await engine.response(run, request, artifacts)
        _, _, context = complete.call_args.args
        self.assertEqual(len(context["evidence"][0]["text"]), 400)
        source = context["analysis"]["claims"][0]["sources"][0]
        self.assertEqual(len(source["excerpt"]), 300)
        self.assertEqual(source["url"], "https://example.com/prism")
        self.assertEqual(result["citations"][0]["text"], evidence[0]["text"])

    async def test_speaker_answer_receives_intro_and_publisher_credit(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        store = RunStore(directory)
        self.addCleanup(store.db.close)
        request = {"videoId": "abcdefghijk", "mode": "chat", "question": "Speaker name?",
                   "transcript": [{"startTime": 0, "text": "Welcome to the keynote."}]}
        run, _ = store.create(request, "speaker")
        engine = Engine(store, None)
        artifacts = {"video": {"evidence": [], "coverage": {}},
                     "source": {"description": "Speaker: Taylor Example."}}
        with patch.object(engine, "complete", return_value={"entities": []}):
            artifacts["entities"] = await engine.entities(run, request, artifacts)
        with patch.object(engine, "complete", return_value="The YouTube description credits Taylor Example.") as complete:
            await engine.response(run, request, artifacts)
        _, instruction, data = complete.call_args.args
        self.assertIn("If the sources do not name a speaker", instruction)
        self.assertEqual(data["analysis"]["entities"]["speakerCredits"]["description"], "Speaker: Taylor Example.")
        self.assertEqual(data["evidence"][0]["startTime"], 0)

    async def test_full_review_prepares_evidence_without_embedding(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        store = RunStore(directory)
        self.addCleanup(store.db.close)
        request = {
            "videoId": "abcdefghijk",
            "mode": "full",
            "semantic": True,
            "transcript": [
                {"text": f"Neural network evidence segment {index}.", "startTime": index}
                for index in range(346)
            ],
        }
        run, _ = store.create(request, "full-review-evidence")
        with patch("workflow.engine.asyncio.to_thread") as worker:
            result = await Engine(store, None).video(run, request, {})
        worker.assert_not_awaited()
        self.assertEqual(result["totalChunks"], 346)
        self.assertEqual(result["selectedChunks"], 32)

    async def test_provider_json_mode_requests_json_explicitly(self):
        import json
        import httpx
        directory = self.enterContext(tempfile.TemporaryDirectory())
        store = RunStore(directory)
        self.addCleanup(store.db.close)
        run, _ = store.create({"videoId": "abcdefghijk", "mode": "related"}, "provider-json")
        engine = Engine(store, None)
        engine.credentials["groq"] = "fixture-only"

        def provider(request):
            payload = json.loads(request.content)
            self.assertEqual(payload["response_format"], {"type": "json_object"})
            self.assertIn("json", payload["messages"][0]["content"].lower())
            return httpx.Response(200, json={"choices": [{"message": {"content": '{"query":"prisms"}'}}]})

        original = httpx.AsyncClient
        with patch("workflow.engine.httpx.AsyncClient", side_effect=lambda **options: original(transport=httpx.MockTransport(provider), **options)):
            result = await engine.complete(run, 'Return {"query":"search topic"}.', [])
        self.assertEqual(result, {"query": "prisms"})

    async def test_provider_rate_limit_respects_retry_after(self):
        import httpx
        directory = self.enterContext(tempfile.TemporaryDirectory())
        store = RunStore(directory)
        self.addCleanup(store.db.close)
        run, _ = store.create({"videoId": "abcdefghijk", "mode": "related"}, "provider-backoff")
        engine = Engine(store, None)
        engine.credentials["groq"] = "fixture-only"
        responses = iter([
            httpx.Response(429, headers={"Retry-After": "13"}),
            httpx.Response(429, headers={"Retry-After": "120"}),
        ])
        original = httpx.AsyncClient
        transport = httpx.MockTransport(lambda request: next(responses))
        with patch("workflow.engine.httpx.AsyncClient", side_effect=lambda **options: original(transport=transport, **options)):
            with patch("workflow.engine.asyncio.sleep") as sleep:
                with self.assertRaisesRegex(ValueError, "Retry after 120 seconds"):
                    await engine.complete(run, 'Return {"query":"search topic"}.', [])
                sleep.assert_awaited_once_with(13)

    async def test_real_graph_resumes_completed_stage(self):
        with tempfile.TemporaryDirectory() as directory:
            store = RunStore(directory)
            run, _ = store.create({"videoId": "abcdefghijk", "mode": "summary", "transcript": [{"text": "A prism splits light.", "startTime": 3}]}, "engine")
            engine = Engine(store, None)
            async def complete(*args, **kwargs):
                return "A prism splits light 【E1】."
            engine.complete = complete
            await engine.execute(run)
            record = store.get(run)
            self.assertEqual(record["status"], "completed")
            self.assertEqual(record["artifacts"]["response"]["answer"], "A prism splits light [E1].")
            self.assertEqual(len(record["artifacts"]["response"]["citations"]), 1)
            store.status(run, "interrupted")
            store.transition(run, "queued", "run.status_changed", "Resume queued",
                             from_statuses={"interrupted"})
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

    def test_resuming_legacy_rate_failure_schedules_without_provider_request(self):
        from fastapi.testclient import TestClient
        store = self.server.store
        headers = {"X-YTMind-Extension": "a" * 32, "Authorization": "Bearer " + self.server.token}
        with TestClient(self.server.app) as client:
            run, _ = store.create({"videoId": "abcdefghijk", "mode": "full"}, "old-cooldown")
            self.addCleanup(store.delete, run)
            store.transition(run, "failed", "run.failed", "Groq rate limit reached (429). Retry after 900 seconds.")
            with patch.dict(self.server.engine.access, {"youtube": True, "cloud": True}), \
                 patch.object(self.server.engine, "groq_retry_at", 0), patch.object(self.server.engine, "start") as start:
                result = client.post(f"/runs/{run}/resume", headers=headers)
                self.assertEqual(result.status_code, 200)
                self.assertEqual(result.json()["retryAt"], store.groq_retry_at(run))
                self.assertEqual(store.get(run)["status"], "paused")
                start.assert_not_called()

    def test_frame_search_returns_only_bounded_matching_pages(self):
        import httpx
        from fastapi.testclient import TestClient

        def provider(request):
            self.assertEqual(request.url.host, "vision.googleapis.com")
            self.assertEqual(request.headers["x-goog-api-key"], "fixture-only")
            return httpx.Response(200, json={"responses": [{"webDetection": {
                "pagesWithMatchingImages": [
                    {"url": "https://example.com/credit", "pageTitle": "<b>Speaker</b> credits",
                     "fullMatchingImages": [{"url": "https://example.com/frame.jpg"}]},
                    {"url": "https://example.com/similar", "pageTitle": "Similar page"},
                ],
            }}]})

        upstream = httpx.AsyncClient(transport=httpx.MockTransport(provider))
        with TestClient(self.server.app) as client:
            headers = {"X-YTMind-Extension": "a" * 32, "Authorization": "Bearer " + self.server.token}
            with patch.dict(os.environ, {"GOOGLE_VISION_API_KEY": "fixture-only"}), \
                 patch.dict(self.server.engine.access, {"cloud": True, "youtube": True}), \
                 patch.object(self.server.httpx, "AsyncClient", return_value=upstream):
                result = client.post("/frame-matches", headers=headers,
                                     json={"image": "data:image/jpeg;base64,AA==", "timestamp": 5})
                self.assertEqual(result.status_code, 200)
                self.assertEqual(result.json()["matches"], [{"title": "Speaker credits", "url": "https://example.com/credit"}])

    def test_speaker_suggestion_requires_an_exact_source(self):
        from fastapi.testclient import TestClient
        caption = "I'm Taylor Example, today's presenter."
        evidence = {"captions": [caption], "frameSearch": {"timestamp": 12}}
        topic_title = "Sohail Afridi Enters Punjab"
        headers = {"X-YTMind-Extension": "a" * 32, "Authorization": "Bearer " + self.server.token}
        with TestClient(self.server.app) as client, \
             patch.dict(self.server.engine.access, {"cloud": True, "youtube": True}), \
             patch.object(self.server.engine, "complete", side_effect=[
                 {"name": "Taylor Example", "source": caption},
                 {"name": "Other Person", "source": caption},
                 {"name": "Sohail Afridi", "source": topic_title},
             ]):
            first = client.post("/speaker-suggestion", json=evidence, headers=headers)
            self.assertEqual(first.json(), {"name": "Taylor Example", "source": caption})
            second = client.post("/speaker-suggestion", json=evidence, headers=headers)
            self.assertEqual(second.json(), {"name": "", "source": ""})
            third = client.post("/speaker-suggestion", json={**evidence, "title": topic_title}, headers=headers)
            self.assertEqual(third.json(), {"name": "", "source": ""})

    def test_publisher_name_requires_a_caption_address_and_reply(self):
        captions = ["जी शफकत साहब एतजाज की बात की है", "देखिए अभी तक तो कोई कॉल नहीं"]
        tags = ["Shafqat Abbas", "Sohail Afridi news"]
        self.assertEqual(self.server.addressed_guest(captions, tags)["name"], "Shafqat Abbas")
        self.assertIsNone(self.server.addressed_guest(captions[:1], tags))

    def test_local_provider_uses_env_key_and_only_known_operations(self):
        import httpx
        from fastapi.testclient import TestClient

        def response(request):
            self.assertEqual(str(request.url), "https://api.groq.com/openai/v1/models")
            self.assertEqual(request.headers["Authorization"], "Bearer fixture-only-key")
            return httpx.Response(200, json={"data": [{"id": "fixture-model"}]})

        upstream = httpx.AsyncClient(transport=httpx.MockTransport(response))
        with TestClient(self.server.app) as client:
            headers = {"X-YTMind-Extension": "a" * 32,
                       "Authorization": "Bearer " + self.server.token}
            path = "/provider/groq/"
            self.assertEqual(client.get(path + "models").status_code, 403)
            self.assertEqual(client.get(path + "unknown", headers=headers).status_code, 404)
            with patch.dict(os.environ, {"GROQ_API_KEY": "fixture-only-key"}), \
                 patch.object(self.server.httpx, "AsyncClient", return_value=upstream):
                result = client.get(path + "models", headers=headers)
                self.assertEqual(result.status_code, 200)
                self.assertEqual(result.json(), {"data": [{"id": "fixture-model"}]})
                self.assertNotIn("fixture-only-key", result.text)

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

    def test_pause_finishes_stream_and_resume_keeps_checkpoint(self):
        from fastapi.testclient import TestClient
        with TestClient(self.server.app) as client:
            run_id, _ = self.server.store.create(
                {"videoId": "abcdefghijk", "mode": "summary"}, "pause-test")
            self.server.store.checkpoint(run_id, "video", {"evidence": ["saved"]})
            headers = {"X-YTMind-Extension": "a" * 32,
                       "Authorization": "Bearer " + self.server.token}
            path = "/runs/" + run_id
            self.assertEqual(client.post(path + "/pause", headers=headers).json()["status"], "paused")
            self.assertIn('"status": "paused"', client.get(path + "/events", headers=headers).text)
            with patch.object(self.server.engine, "start"):
                self.assertEqual(client.post(path + "/resume", headers=headers).status_code, 200)
            self.assertEqual(self.server.store.get(run_id)["artifacts"]["video"]["evidence"], ["saved"])

    def test_waiting_run_accepts_matching_video_evidence_once(self):
        import uuid
        from fastapi.testclient import TestClient
        with TestClient(self.server.app) as client:
            headers = {"X-YTMind-Extension": "a" * 32,
                       "Authorization": "Bearer " + self.server.token,
                       "Idempotency-Key": str(uuid.uuid4())}
            with patch.object(self.server.engine, "start"):
                created = client.post("/runs", headers=headers,
                                      json={"videoId": "abcdefghijk", "mode": "summary",
                                            "fetchCaptions": False}).json()
                run_id = created["runId"]
                self.server.store.transition(run_id, "waiting_for_input",
                                             "run.status_changed", "Evidence needed",
                                             from_statuses={"queued"})
                stream = client.get("/runs/" + run_id + "/events", headers=headers)
                self.assertIn('"status": "waiting_for_input"', stream.text)
                path = "/runs/" + run_id + "/supply"
                evidence = {"videoId": "abcdefghijk",
                            "transcript": [{"startTime": 3, "text": "A prism splits light."}]}
                self.assertEqual(client.post(path, headers=headers,
                                             json={**evidence, "videoId": "wrongvideo1"}).status_code, 409)
                self.assertEqual(client.post(path, headers=headers, json=evidence).status_code, 200)
                self.assertEqual(client.post(path, headers=headers, json=evidence).status_code, 409)
                self.assertEqual(self.server.store.get(run_id)["status"], "queued")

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
