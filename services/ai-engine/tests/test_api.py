import asyncio

import httpx
import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app


class TrackingTransport(httpx.MockTransport):
    closed = False

    async def aclose(self) -> None:
        self.closed = True
        await super().aclose()


def test_startup_and_shutdown():
    transport = TrackingTransport(lambda _: pytest.fail("Startup contacted Ollama"))
    app = create_app(Settings(), transport=transport)
    with TestClient(app, base_url="http://127.0.0.1") as client:
        assert client.get("/api/v1/health").status_code == 200
        assert not transport.closed
    assert transport.closed


@pytest.fixture
def make_client():
    def make(handler, **overrides):
        settings = Settings(
            _env_file=None,
            ollama_base_url="http://ollama.internal:11434",
            **overrides,
        )
        app = create_app(settings, transport=httpx.MockTransport(handler))
        return TestClient(app, base_url="http://127.0.0.1")

    return make


def test_health_and_request_ids(make_client):
    with make_client(lambda _: pytest.fail("Health contacted Ollama")) as client:
        response = client.get("/api/v1/health", headers={"X-Request-ID": "caller-value"})
        assert response.json() == {"status": "ok"}
        request_id = response.headers["X-Request-ID"]
        assert len(request_id) == 32
        assert client.get("/api/v1/health").headers["X-Request-ID"] != request_id


def test_status_and_provider_discovery(make_client):
    def handler(request):
        assert request.method == "GET"
        assert str(request.url) == "http://ollama.internal:11434/api/tags"
        return httpx.Response(200, json={"models": []})

    with make_client(handler, connect_timeout_seconds=0.5, request_timeout_seconds=2) as client:
        providers = [{"name": "ollama", "status": "available"}]
        assert client.get("/api/v1/providers").json() == {"providers": providers}
        assert client.get("/api/v1/models").json() == {"models": [], "providers": providers}
        assert client.get("/api/v1/system/status").json() == {
            "status": "operational",
            "bind_host": "127.0.0.1",
            "bind_port": 8000,
            "connect_timeout_seconds": 0.5,
            "request_timeout_seconds": 2,
            "providers": providers,
        }


def test_model_discovery(make_client):
    payload = {"models": [{"name": "qwen2.5:3b", "size": 123}, {"name": "llama3.2:latest"}]}
    with make_client(lambda _: httpx.Response(200, json=payload)) as client:
        response = client.get("/api/v1/models?provider_url=http://other.invalid")
        assert response.status_code == 200
        assert response.json()["models"] == [
            {"provider": "ollama", "name": "qwen2.5:3b"},
            {"provider": "ollama", "name": "llama3.2:latest"},
        ]


def test_model_discovery_separates_installed_models_from_generation_permissions(make_client):
    models = [{"name": name} for name in ("qwen2.5:0.5b", "llama3.1:8b")]
    with make_client(lambda _: httpx.Response(200, json={"models": models})) as client:
        result = client.get("/api/v1/models?include_eligibility=true")
        assert result.json()["models"] == [
            {"provider": "ollama", "name": "qwen2.5:0.5b", "generation_allowed": True},
            {"provider": "ollama", "name": "llama3.1:8b", "generation_allowed": False},
        ]


@pytest.mark.parametrize(
    ("handler", "status"),
    [
        (lambda _: httpx.Response(503, text="private upstream body"), "unavailable"),
        (lambda _: httpx.Response(200, text="private non-JSON body"), "invalid_response"),
        (lambda _: httpx.Response(200, json={"models": [{}]}), "invalid_response"),
        (lambda _: httpx.Response(200, json={}), "invalid_response"),
    ],
)
def test_upstream_failure(make_client, handler, status):
    with make_client(handler) as client:
        response = client.get("/api/v1/models")
        assert response.status_code == 200
        assert response.json() == {
            "models": [],
            "providers": [{"name": "ollama", "status": status}],
        }
        assert client.get("/api/v1/system/status").json()["status"] == "degraded"


@pytest.mark.parametrize(
    ("exception", "status"),
    [(httpx.ConnectError, "unavailable"), (httpx.ConnectTimeout, "timeout")],
)
def test_connection_failure(make_client, exception, status):
    def handler(request):
        assert request.extensions["timeout"]["connect"] == 0.5
        raise exception("private upstream error", request=request)

    with make_client(handler, connect_timeout_seconds=0.5) as client:
        assert client.get("/api/v1/providers").json()["providers"][0]["status"] == status


def test_total_request_deadline(make_client):
    async def handler(_):
        await asyncio.sleep(1)
        pytest.fail("Provider call exceeded its deadline")

    with make_client(handler, request_timeout_seconds=0.01) as client:
        assert client.get("/api/v1/providers").json()["providers"][0]["status"] == "timeout"


def test_safe_errors(make_client, caplog):
    def handler(_):
        raise RuntimeError("private exception text")

    with make_client(handler) as client:
        response = client.get("/api/v1/models")
        assert response.status_code == 500
        assert response.json() == {
            "code": "internal_error",
            "message": "Internal service error.",
            "request_id": response.headers["X-Request-ID"],
        }
        missing = client.get("/private-route?secret=yes")
        assert missing.status_code == 404
        assert missing.json()["code"] == "not_found"
        assert client.post("/api/v1/health").status_code == 405

    assert "private exception text" not in caplog.text
    assert "secret=yes" not in caplog.text


@pytest.mark.parametrize("headers", [{"Origin": "http://localhost"}, {"Sec-Fetch-Mode": "navigate"}])
def test_browser_requests_denied(make_client, headers):
    with make_client(lambda _: pytest.fail("Browser request contacted Ollama")) as client:
        response = client.get("/api/v1/models", headers=headers)
        assert response.status_code == 403
        assert "Access-Control-Allow-Origin" not in response.headers
        assert client.get("/docs").status_code == 404
        assert client.get("/api/v1/health", headers={"Host": "external.invalid"}).status_code == 400
