# Shadow AI Engine

In each PowerShell window, start at the repository root and run `$repo = (Get-Location).Path`.

The FastAPI conversation service uses Ollama by default and includes six opt-in cloud adapters for future approved text generation. The conversation engine validates caller-supplied history, prepends the server prompt, checks the configured allowlist and the installed model tags, and reserves a generation slot. The provider interface supports discovery, availability, generation, streaming, and typed upstream errors. Ollama uses its [model discovery](https://docs.ollama.com/api/tags) and [chat](https://docs.ollama.com/api/chat) endpoints. The adapter converts Ollama's newline-delimited JSON to Server-Sent Events (SSE) as text arrives.

## Configure and start on Windows

Use the existing Python 3.12 virtual environment with Ollama running. Process environment variables take precedence over optional settings in the service directory's `.env`. Generate the service token in PowerShell and keep it in the process environment. This example creates a 32-byte random token without printing it. Stop any existing AI Engine on port 8000 using the terminal or service manager that started it before running the commands.

```powershell
Set-Location -LiteralPath (Join-Path $repo 'services\ai-engine')
$python = Join-Path (Get-Location).Path '.venv\Scripts\python.exe'
& $python --version
$env:SHADOW_AI_SERVICE_TOKEN = & $python -c "import secrets; print(secrets.token_hex(32))"
$engine = Start-Process -FilePath $python -ArgumentList '-m', 'app.main' -WorkingDirectory (Get-Location).Path -WindowStyle Hidden -PassThru
```

The child process inherits the token. Run the verification commands below in the same window or securely configure the same value in the trusted caller. To stop the example service, use `Stop-Process -Id $engine.Id`.

| Environment variable | Default | Meaning |
| --- | --- | --- |
| `SHADOW_AI_SERVICE_TOKEN` | Unset | Secret bearer token. Unset and blank values disable chat. |
| `SHADOW_AI_OLLAMA_BASE_URL` | `http://127.0.0.1:11434` | Loopback HTTP(S) endpoint. The production service rejects non-loopback addresses and resolves `localhost` to `127.0.0.1`. URLs with credentials, queries or fragments are rejected. |
| `SHADOW_AI_CONNECT_TIMEOUT_SECONDS` | `1.0` | Connect timeout for both discovery and generation, greater than 0 and at most 10 seconds. |
| `SHADOW_AI_REQUEST_TIMEOUT_SECONDS` | `3.0` | Discovery deadline, greater than 0 and at most 30 seconds. |
| `SHADOW_AI_GENERATION_TIMEOUT_SECONDS` | `180` | Separate generation deadline, greater than 0 and at most 300 seconds. |
| `SHADOW_AI_MODEL_ALLOWLIST` | `["qwen2.5:0.5b"]` | JSON array of exact model tags, up to 32 entries. |
| `SHADOW_AI_SYSTEM_PROMPT` | Built-in Shadow OS text-conversation identity | Server-controlled first message, up to 4,096 characters. |
| `SHADOW_AI_MAX_CONCURRENT_GENERATIONS` | `1` | Active requests per service process, from 1 to 4. Additional requests are rejected immediately. |
| `SHADOW_AI_CONTEXT_WINDOW` | `2048` | Default and maximum context window for callers, from 256 to 4,096 tokens. |
| `SHADOW_AI_MAX_GENERATED_TOKENS` | `256` | Default and maximum generated tokens for callers, from 1 to 1,024. |
| `SHADOW_AI_TEMPERATURE` | `0.7` | Default temperature, from 0 to 2. |
| `SHADOW_AI_OLLAMA_KEEP_ALIVE` | `0` | Seconds Ollama should retain an idle model, from 0 to 60. Zero requests unloading after generation. |

## HTTP API

The supported entry point binds to `127.0.0.1:8000`. Requests carrying browser Origin or Fetch Metadata headers are rejected. CORS and interactive API docs are disabled. Logs contain request metadata and omit chat text and tokens. Treat model output as untrusted text and escape it normally when displaying it.

| Endpoint | Response |
| --- | --- |
| `GET /api/v1/health` | Process liveness, independent of Ollama. |
| `GET /api/v1/system/status` | Operational or degraded status, bind details and discovery timeout/status. |
| `GET /api/v1/providers` | Local discovery status. Use `?include_cloud=true` for cloud configuration and capability metadata. |
| `GET /api/v1/models` | Installed Ollama models and provider status. Use `?include_cloud=true` to include configured and unverified cloud catalog entries. |
| `POST /api/v1/chat` | One JSON assistant response. |
| `POST /api/v1/chat/stream` | UTF-8 SSE stream after validation and model discovery. |

Both POST routes require `Authorization: Bearer <service-token>` and `Content-Type: application/json`. They accept the same body.

```json
{
  "provider": "ollama",
  "model": "qwen2.5:0.5b",
  "messages": [
    {"role": "user", "content": "What is Shadow OS?"},
    {"role": "assistant", "content": "A local AI assistant platform."},
    {"role": "user", "content": "Summarize that in three words."}
  ],
  "options": {"temperature": 0.7, "context_window": 2048, "max_tokens": 64}
}
```

Provider, model and options default to Ollama, Qwen and the generation settings above. Supply 1 to 32 messages using the `user` and `assistant` roles, ending with a user message. Each message requires non-whitespace text and has a 4,096-character limit. Combined content is limited to 16,384 UTF-8 bytes and the raw body to 65,536 bytes. Query parameters, unknown JSON fields and out-of-range options are rejected.

A successful JSON response includes `request_id`, `provider`, `model`, `message` (role `assistant` and text `content`), `status` (`completed`), nullable `finish_reason`, nullable `usage`, and `generation_duration_ms`. Usage contains `prompt_tokens` and `completion_tokens` when reported. A missing count is null. When both are missing, `usage` is null. Duration uses Ollama's reported total in milliseconds when available. Otherwise the service measures elapsed generation time after discovery.

Each SSE event's JSON data includes `request_id`, `provider`, and `model`.

| Event | Additional fields |
| --- | --- |
| `start` | None. The service accepted the request and checked the model. |
| `delta` | `delta` contains the next piece of assistant text. Concatenate these pieces to reconstruct the answer. |
| `done` | `status: "completed"`, `finish_reason`, `usage`, and `generation_duration_ms`. |
| `error` | `status: "failed"`, `code`, and `message`. Mark partial output as incomplete or discard it. An EOF without a terminal event indicates interruption. |

Errors before SSE headers use the same JSON envelope as the non-streaming route, with `code`, `message`, and `request_id`. Statuses include 401 for authentication, 413 for oversized bodies, 422 for invalid input or provider/model selection, 429 when busy, 502 for invalid upstream data or an interrupted generation, 503 for unavailable generation or providers, 504 for timeouts, and 500 for internal failures. The `X-Request-ID` header matches the JSON and SSE request ID.

## Verify on Windows

```powershell
Set-Location -LiteralPath (Join-Path $repo 'services\ai-engine')
$python = Join-Path (Get-Location).Path '.venv\Scripts\python.exe'
& $python -m pytest -v
& $python -m ruff check .
& $python -m compileall app tests
```

The automated tests use HTTPX mock transports and run independently of Ollama.

With the service running and the same token configured in this window, verify discovery and non-streaming generation.

```powershell
$base = 'http://127.0.0.1:8000/api/v1'
Invoke-RestMethod "$base/health"
Invoke-RestMethod "$base/system/status"
Invoke-RestMethod "$base/providers"
Invoke-RestMethod "$base/models"
$headers = @{ Authorization = "Bearer $env:SHADOW_AI_SERVICE_TOKEN" }
$body = @{ messages = @(@{ role = 'user'; content = 'Reply with a short greeting.' }); options = @{ max_tokens = 32 } } | ConvertTo-Json -Depth 6 -Compress
Invoke-RestMethod "$base/chat" -Method Post -Headers $headers -ContentType 'application/json' -Body $body
```

This command prints each SSE line as it arrives.

```powershell
@'
import json
import os
from urllib.request import Request, urlopen

body = {"messages": [{"role": "user", "content": "Reply with a short greeting."}],
        "options": {"max_tokens": 32}}
request = Request(
    "http://127.0.0.1:8000/api/v1/chat/stream",
    data=json.dumps(body).encode(),
    headers={"Content-Type": "application/json",
             "Authorization": "Bearer " + os.environ["SHADOW_AI_SERVICE_TOKEN"]},
)
with urlopen(request, timeout=190) as response:
    for line in response:
        print(line.decode().rstrip(), flush=True)
'@ | & $python -
```

## Troubleshooting and limitations

- `generation_disabled` means the engine process needs the token at startup. `invalid_authentication` means the caller needs the same bearer token as the engine.
- If discovery reports `unavailable`, check that Ollama is running at the configured address. For `model_not_installed`, compare the exact tag with `GET /api/v1/models`. For `model_disallowed`, check the server allowlist.
- The defaults target an 8 GB Windows computer. Use Qwen with a short history and one generation at a time. The installed Llama 8B model can be slow or exhaust RAM. It requires an explicit allowlist entry and a request naming it. A byte-valid history may still exceed the configured token window.
- A 429 means the engine is busy. Retry after the active request finishes. A generation timeout can indicate slow model loading or memory pressure. Check Ollama and keep the context and output small.
- Callers supply the full history for each turn. The engine stores no conversations or cross-user memory. Ollama manages local model unloading. Production cloud generation is blocked pending trusted approval integration. Chat is restricted to text and has no tool calls, automatic downloads or provider/model fallback.
- If `Unable to create process` points to the Microsoft Store `WindowsApps` alias, run the checks from a PowerShell session that can launch the installed Python 3.12 interpreter.

## Hybrid providers and privacy

The conversation engine applies routing, limits, and approvals before dispatch. Each cloud adapter uses a separate HTTPX client and a fixed HTTPS destination. TLS verification is on. Redirects, proxy environment inheritance, caller-provided headers, tools, browsing, and automatic generation retries are disabled. Provider output is untrusted text. The service performs no cloud connectivity checks or remote catalog discovery. Ollama discovery still uses `/api/tags`.

| Policy | Behavior |
| --- | --- |
| `local_only` | Routes to Ollama and denies cloud processing. |
| `local_first_approval` (default) | A request without a provider defaults to Ollama. Cloud requires an explicit provider and model, and verified approval. A local failure returns a local error. |
| `manual` | Requires an explicit provider and model for every request. Cloud still requires verified approval. |

Privacy mode defaults to on and denies cloud processing under every routing policy. Global and per-provider enablement default to off. Configuration failures are isolated from Ollama. A malformed global cloud setting restores the default local-first policy and blocks cloud processing. On the three status/discovery endpoints, `?include_cloud=true` adds classification, enabled and configured state, connectivity, streaming support, approval requirement, and catalog source. Configured cloud entries have connectivity `not_checked` and models have `verified: false`. An eligible configuration reports `approval_required`. Overall system health continues to reflect Ollama.

### Protocols

Each cloud adapter supports text JSON and upstream SSE. Streaming success requires the provider's completion marker or, for Gemini, a terminal finish reason followed by a complete SSE body. An explicit output-token limit may produce a successful answer with finish reason `length`. Other incomplete streams produce an error. The cloud response limit is 1 MiB for both modes and the SSE event data limit is 64 KiB.

| Provider | POST destination and authentication | Request fields and response format |
| --- | --- | --- |
| Gemini | `generativelanguage.googleapis.com/v1beta/models/{id}:generateContent` or `:streamGenerateContent?alt=sse`, `x-goog-api-key` | `systemInstruction`, text `contents` with roles `user` and `model`, and `generationConfig.maxOutputTokens`. JSON and SSE carry candidates, text parts, finish reasons, and optional `usageMetadata`. Prompt or candidate blocking becomes `provider_content_blocked`. [Google documentation](https://ai.google.dev/api/generate-content) |
| Groq | `api.groq.com/openai/v1/chat/completions`, bearer key | `model`, `messages`, `stream`, and `max_completion_tokens`. JSON uses `choices[].message` and `usage`. SSE uses deltas and `[DONE]`. Compound models are excluded. [Groq documentation](https://console.groq.com/docs/api-reference) |
| Hugging Face | `router.huggingface.co/v1/chat/completions`, bearer inference token | Explicit model repository, optionally with an official provider suffix, plus `messages`, `stream`, and `max_tokens`. JSON chat choices, optional usage, and SSE deltas where supported by the selected model and serving provider. Hugging Face may route a repository ID without a provider suffix. [Hugging Face documentation](https://huggingface.co/docs/inference-providers/tasks/chat-completion) |
| Claude | `api.anthropic.com/v1/messages`, `x-api-key`, `anthropic-version: 2023-06-01` | Separate `system`, plus `model`, `messages`, `stream`, and `max_tokens`. JSON uses text blocks and input/output usage. SSE uses message and text block events through `message_stop`. [Messages API](https://platform.claude.com/docs/en/api/messages), [Claude streaming](https://platform.claude.com/docs/en/build-with-claude/streaming) |
| OpenAI | `api.openai.com/v1/responses`, bearer key | `model`, `instructions`, text message `input`, `max_output_tokens`, and `stream`. Sends `store: false`, `background: false`, an empty tools list, and `tool_choice: none`. JSON uses assistant `output_text` blocks and input/output usage. SSE uses text deltas and response completion or token-limit events. [Responses API](https://developers.openai.com/api/reference/resources/responses/methods/create), [streaming events](https://developers.openai.com/api/reference/resources/responses/streaming-events) |
| OpenRouter | `openrouter.ai/api/v1/chat/completions`, bearer key | Explicit model and one configured downstream provider, plus `messages`, `stream`, and `max_tokens`. Sends `allow_fallbacks: false`, `require_parameters: true`, and `data_collection: deny`. JSON uses chat choices and usage. SSE uses deltas, requested usage and `[DONE]`. OpenRouter and the selected downstream provider may process the request. [OpenRouter API](https://openrouter.ai/docs/api_reference/overview), [routing restrictions](https://openrouter.ai/docs/guides/routing/provider-selection) |

Cloud requests reject `context_window`. OpenAI rejects a caller-supplied temperature because support varies by model. Claude accepts temperatures up to 1. The other adapters forward an explicitly supplied temperature in the provider's documented field. Keep allowlists restricted to models that support text chat and the requested options. The configured catalog does not attest to a model's account access, supported options, response schema, availability, or billing.

### Cloud configuration and limits

Use ordinary process environment variables or the ignored service-local `.env`. See [.env.example](.env.example) for exact names. For each prefix `GEMINI`, `GROQ`, `HUGGINGFACE`, `CLAUDE`, `OPENAI`, and `OPENROUTER`, configure `SHADOW_AI_<PREFIX>_ENABLED`, `_API_KEY`, and `_MODEL_ALLOWLIST`. The allowlist is a JSON array of exact identifiers. The optional `_DEFAULT_MODEL` must appear in that array. Cloud calls still name their model explicitly. OpenRouter requires `SHADOW_AI_OPENROUTER_DOWNSTREAM_PROVIDER` as an official provider slug. Keep real credentials out of version control, logs, and client storage.

| Variable | Default |
| --- | --- |
| `SHADOW_AI_CLOUD_MAX_REQUESTS_PER_MINUTE` | 5 in a rolling 60-second window |
| `SHADOW_AI_CLOUD_MAX_REQUESTS_PER_DAY` | 50 per UTC calendar day |
| `SHADOW_AI_CLOUD_MAX_OUTPUT_TOKENS` | 512 maximum. Omitted `max_tokens` uses the lower of this and the ordinary generation default. |
| `SHADOW_AI_CLOUD_MAX_INPUT_BYTES` | 20,480 bytes of serialized outbound JSON, including the system instructions |
| `SHADOW_AI_CLOUD_MAX_CONCURRENT_REQUESTS` | 1 shared cloud slot |
| `SHADOW_AI_CLOUD_REQUEST_TIMEOUT_SECONDS` | 60-second generation deadline |

Quota reservations count failed and interrupted attempts, including attempts canceled immediately before dispatch. Counters are per process and reset at restart. A valid grant may be consumed before the service learns that cloud capacity or quota is exhausted. In-memory quota provides no durable spend cap. Configure provider-side billing limits before future enablement and verify fees and account terms with each provider.

### Approval contract

The service bearer token authenticates the calling service. Optional `approval_reference` identifies a potential grant. The engine constructs the exact outbound request before verification. Its SHA-256 digest covers a deterministic JSON envelope containing the POST method, provider, model, destination, and final payload with server instructions, messages, mode, generation limits, and any routing restrictions. The verification scope also binds permitted data categories, input and output limits, duration and the `EXTERNAL_API_ACCESS` capability. The digest and raw request stay out of application logs.

The production verifier denies every grant. There is no grant creation endpoint. Future Spring Boot Shadow Security integration must authenticate the end user through a trusted channel, verify the unique grant identifier, match every scope field, check issue and expiration times, and atomically consume the grant once before returning success. Errors and timeouts must fail closed. Mock verifiers live in tests.

Under default privacy settings, this cloud request returns HTTP 403 with `privacy_mode_enabled`. The model string below is illustrative.

```json
{
  "provider": "openai",
  "model": "configured-model-id",
  "messages": [{"role": "user", "content": "Reply with a greeting."}]
}
```

The error envelope contains `code`, `message`, and `request_id`. With otherwise eligible settings a missing grant produces `cloud_approval_required`, and an unverifiable reference produces `invalid_cloud_approval`. Both are 403 responses. The other cloud errors have these meanings.

| HTTP before SSE starts | Codes |
| --- | --- |
| 403 | `cloud_disabled`, `provider_disabled`, `privacy_mode_enabled` |
| 413 | `request_too_large` |
| 422 | `model_not_allowed`, `unsupported_provider_option`, `unsupported_model_capability`, `provider_content_blocked` |
| 429 | `provider_rate_limited` from the upstream, `provider_quota_exceeded` from the engine |
| 502 | `provider_authentication_failed`, `provider_billing_required`, `provider_invalid_response`, `generation_interrupted` |
| 503 | `provider_not_configured`, `provider_unavailable` |
| 504 | `provider_timeout` |

After SSE headers arrive, generation failure uses one terminal `error` event with the same code and request ID. Cloud adapter verification uses HTTPX mocks. Production cloud inference and live cloud testing remain blocked. Run local JSON and SSE verification against a deliberately started copy of this revision when the target port is free. The existing running service may be an earlier revision.
