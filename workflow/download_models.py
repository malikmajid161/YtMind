"""Download only required public model files with bounded HTTP timeouts.

Files are atomically replaced after successful downloads. A completion marker
prevents the runtime from treating a partial directory as an installed model.
"""
import argparse
import json
import hashlib
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import httpx
from .knowledge import EMBED_MODEL, NLI_MODEL

ROOT = Path(__file__).resolve().parent.parent / "artifacts" / "workflow-models"
CHUNK_SIZE = 8_000_000
ALLOWED = {"config.json", "modules.json", "sentence_bert_config.json", "config_sentence_transformers.json",
           "tokenizer.json", "tokenizer_config.json", "special_tokens_map.json", "vocab.txt",
           "sentencepiece.bpe.model", "spm.model", "tokenizer.model", "added_tokens.json", "1_Pooling/config.json"}


def download_ranges(client, url, temporary, expected, digest, fresh=False):
    """Resume completed ranges, then verify the entire file before installation.

    Older partial files have no range ledger. Nonempty full blocks are reused
    provisionally, with a full retry if the final repository checksum disagrees.
    """
    chunk_size = CHUNK_SIZE
    ranges = [(start, min(start + chunk_size, expected) - 1)
              for start in range(0, expected, chunk_size)]
    ledger_path = temporary.with_suffix(".download.json")
    completed = set()
    if not fresh and temporary.exists():
        try:
            ledger = json.loads(ledger_path.read_text())
            if ledger.get("sha256") == digest and ledger.get("size") == expected:
                completed = set(ledger["completed"])
        except (OSError, ValueError, KeyError):
            pass
        if not completed and digest:
            with temporary.open("rb") as source:
                for start, end in ranges:
                    source.seek(start)
                    block = source.read(end - start + 1)
                    if len(block) == end - start + 1 and any(block):
                        completed.add(start)
    lock = threading.Lock()
    finished_bytes = sum(end - start + 1 for start, end in ranges if start in completed)
    print(f"Resuming {temporary.name}: {finished_bytes:,}/{expected:,} bytes available", flush=True)
    mode = "r+b" if temporary.exists() and not fresh else "w+b"
    with temporary.open(mode) as output:
        def save_ledger():
            staging = ledger_path.with_suffix(".tmp")
            staging.write_text(json.dumps({"sha256": digest, "size": expected, "completed": sorted(completed)}))
            staging.replace(ledger_path)

        def fetch_range(bounds):
            nonlocal finished_bytes
            start, end = bounds
            if start in completed:
                return
            for attempt in range(4):
                content = bytearray()
                started = time.monotonic()
                try:
                    with client.stream("GET", url, headers={"Range": f"bytes={start}-{end}"}) as response:
                        response.raise_for_status()
                        if response.status_code != 206 or not response.headers.get("content-range", "").startswith(f"bytes {start}-"):
                            raise ValueError("Model range response failed validation")
                        for block in response.iter_bytes(65536):
                            content.extend(block)
                            if len(content) > end - start + 1 or time.monotonic() - started > 240:
                                raise ValueError("Model range exceeded its download budget")
                    if len(content) != end - start + 1:
                        raise ValueError("Incomplete model range")
                    with lock:
                        output.seek(start)
                        output.write(content)
                        output.flush()
                        completed.add(start)
                        finished_bytes += len(content)
                        save_ledger()
                        print(f"Progress {finished_bytes:,}/{expected:,} bytes ({finished_bytes / expected:.1%})", flush=True)
                    return
                except (httpx.HTTPError, ValueError):
                    if attempt == 3:
                        raise
                    time.sleep(min(8, 2 ** attempt))
        with ThreadPoolExecutor(max_workers=3) as pool:
            list(pool.map(fetch_range, ranges))
        output.truncate(expected)
    with temporary.open("rb") as source:
        valid = hashlib.file_digest(source, "sha256").hexdigest() == digest
    if not valid:
        if fresh:
            raise ValueError("Model checksum verification failed after a full retry")
        print("Partial-file checksum differs; recovering all ranges", flush=True)
        return download_ranges(client, url, temporary, expected, digest, fresh=True)
    ledger_path.unlink(missing_ok=True)
    return expected


def download(name, directory):
    directory.mkdir(parents=True, exist_ok=True)
    with httpx.Client(timeout=httpx.Timeout(30, connect=10), follow_redirects=True) as client:
        response = client.get("https://huggingface.co/api/models/" + name, params={"blobs": "true"})
        response.raise_for_status()
        model_info = response.json()
        revision = model_info["sha"]
        metadata = {item["rfilename"]: item for item in model_info["siblings"]}
        files = set(metadata)
        weights = "model.safetensors" if "model.safetensors" in files else "pytorch_model.bin"
        if weights not in files:
            raise ValueError("Model repository has no supported single-file weights")
        for filename in sorted(files & (ALLOWED | {weights})):
            target = directory / filename
            target.parent.mkdir(parents=True, exist_ok=True)
            if target.exists() and target.stat().st_size:
                digest = metadata[filename].get("lfs", {}).get("sha256")
                if digest:
                    with target.open("rb") as existing:
                        if hashlib.file_digest(existing, "sha256").hexdigest() == digest:
                            continue
            temporary = target.with_suffix(target.suffix + ".part")
            size = 0
            try:
                url = "https://huggingface.co/" + name + "/resolve/" + revision + "/" + filename + "?download=true"
                expected = metadata[filename].get("size", 0)
                if expected > 1_500_000_000:
                    raise ValueError("Model file exceeds download budget")
                if expected > 8_000_000:
                    size = download_ranges(client, url, temporary, expected,
                                           metadata[filename].get("lfs", {}).get("sha256"))
                else:
                    data = client.get(url)
                    data.raise_for_status()
                    if len(data.content) > 8_000_000:
                        raise ValueError("Model metadata exceeds download budget")
                    temporary.write_bytes(data.content)
                    size = len(data.content)
                digest = metadata[filename].get("lfs", {}).get("sha256")
                if digest:
                    with temporary.open("rb") as source:
                        if hashlib.file_digest(source, "sha256").hexdigest() != digest:
                            raise ValueError("Model checksum verification failed")
                temporary.replace(target)
                print(f"Downloaded {filename} ({size} bytes)", flush=True)
            except Exception:
                print(f"Download interrupted; retained {temporary.name} for resume", flush=True)
                raise
    (directory / "ready.json").write_text(json.dumps({"model": name, "revision": revision}), encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--only", choices=["embedding", "nli", "both"], default="both")
    args = parser.parse_args()
    for kind, name in [("embedding", EMBED_MODEL), ("nli", NLI_MODEL)]:
        if args.only in {kind, "both"}:
            download(name, ROOT / kind)
