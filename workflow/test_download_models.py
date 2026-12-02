"""Download recovery tests use small range responses and real SHA-256 checks."""
import hashlib
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
import httpx
from workflow.download_models import download_ranges


class DownloadTests(unittest.TestCase):
    def test_existing_partial_only_downloads_missing_ranges(self):
        content = b"abcdefghijklmnopqrstuvwxyz"
        requests = []
        def respond(request):
            start, end = map(int, request.headers["Range"][6:].split("-"))
            requests.append(start)
            return httpx.Response(206, headers={"Content-Range": f"bytes {start}-{end}/{len(content)}"}, content=content[start:end + 1])
        with tempfile.TemporaryDirectory() as directory, httpx.Client(transport=httpx.MockTransport(respond)) as client:
            target = Path(directory) / "model.part"
            target.write_bytes(content[:16])
            with patch("workflow.download_models.CHUNK_SIZE", 8):
                download_ranges(client, "https://example.test/model", target, len(content), hashlib.sha256(content).hexdigest())
            self.assertEqual(target.read_bytes(), content)
            self.assertEqual(sorted(requests), [16, 24])

    def test_corrupt_seed_is_recovered_before_checksum_acceptance(self):
        content = b"abcdefghijklmnop"
        def respond(request):
            start, end = map(int, request.headers["Range"][6:].split("-"))
            return httpx.Response(206, headers={"Content-Range": f"bytes {start}-{end}/{len(content)}"}, content=content[start:end + 1])
        with tempfile.TemporaryDirectory() as directory, httpx.Client(transport=httpx.MockTransport(respond)) as client:
            target = Path(directory) / "model.part"
            target.write_bytes(b"corrupt!")
            with patch("workflow.download_models.CHUNK_SIZE", 8):
                download_ranges(client, "https://example.test/model", target, len(content), hashlib.sha256(content).hexdigest())
            self.assertEqual(target.read_bytes(), content)


if __name__ == "__main__":
    unittest.main()
