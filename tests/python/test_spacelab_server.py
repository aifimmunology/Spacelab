"""Byte-range serving in the `pip install spacelab` server (py/src/spacelab/server.py).

The SpatialData reader fetches parquet footers and row groups by Range; a 200
with the whole file instead makes the browser download multi-GB parquet parts.
"""

import sys
import threading
import urllib.error
import urllib.request
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "py" / "src"))
from spacelab.server import make_server  # noqa: E402

PAYLOAD = bytes(range(256)) * 40  # 10,240 bytes, every offset distinguishable


@pytest.fixture(scope="module")
def base_url(tmp_path_factory):
    data = tmp_path_factory.mktemp("data")
    (data / "part.parquet").write_bytes(PAYLOAD)
    server = make_server(str(data), "127.0.0.1", 0)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_address[1]}"
    server.shutdown()


def get(url, range_header=None):
    req = urllib.request.Request(url, headers={"Range": range_header} if range_header else {})
    try:
        with urllib.request.urlopen(req) as res:
            return res.status, res.headers, res.read()
    except urllib.error.HTTPError as err:
        return err.code, err.headers, err.read()


@pytest.mark.parametrize(
    "header, start, end",
    [
        ("bytes=0-0", 0, 0),
        ("bytes=100-199", 100, 199),
        ("bytes=10000-", 10000, len(PAYLOAD) - 1),
        ("bytes=-8", len(PAYLOAD) - 8, len(PAYLOAD) - 1),
        ("bytes=10200-99999", 10200, len(PAYLOAD) - 1),  # end clamped to the file
    ],
)
def test_serves_the_requested_slice(base_url, header, start, end):
    status, headers, body = get(f"{base_url}/part.parquet", header)
    assert status == 206
    assert body == PAYLOAD[start : end + 1]
    assert headers["Content-Range"] == f"bytes {start}-{end}/{len(PAYLOAD)}"
    assert headers["Content-Length"] == str(end - start + 1)


def test_unsatisfiable_range_is_416(base_url):
    status, headers, _ = get(f"{base_url}/part.parquet", f"bytes={len(PAYLOAD)}-")
    assert status == 416
    assert headers["Content-Range"] == f"bytes */{len(PAYLOAD)}"


def test_no_range_or_multi_range_gets_the_whole_file(base_url):
    for header in (None, "bytes=0-1,5-6"):
        status, _, body = get(f"{base_url}/part.parquet", header)
        assert status == 200
        assert body == PAYLOAD


def test_content_range_is_exposed_to_the_browser(base_url):
    _, headers, _ = get(f"{base_url}/part.parquet", "bytes=0-0")
    assert "Content-Range" in headers["Access-Control-Expose-Headers"]
