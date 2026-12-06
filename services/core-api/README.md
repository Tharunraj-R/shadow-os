# Shadow OS Core API

In each PowerShell window, start at the repository root and run `$repo = (Get-Location).Path`. Add any tools used below to PATH.

## Start on Windows

Build with Java 25.0.2 and the existing Maven installation.

```powershell
Set-Location -LiteralPath (Join-Path $repo 'services\core-api')
mvn.cmd -U '-Dmaven.repo.local=.m2' clean verify
if ($LASTEXITCODE -ne 0) { throw 'The backend build failed.' }
```

Back up PostgreSQL before the first Phase 5 startup. Use your existing database settings.

```powershell
$env:SHADOW_DB_URL = 'jdbc:postgresql://127.0.0.1:5433/shadow_os'
$env:SHADOW_DB_USERNAME = 'shadow_app'
try {
    $env:SHADOW_DB_PASSWORD = [System.Net.NetworkCredential]::new('', (Read-Host 'Local PostgreSQL password' -AsSecureString)).Password
    java -jar (Join-Path $repo 'services\core-api\target\core-api-0.1.0-SNAPSHOT.jar') '--spring.profiles.active=database'
} finally {
    Remove-Item Env:SHADOW_DB_PASSWORD -ErrorAction SilentlyContinue
}
```

To run public status endpoints without PostgreSQL, start the default profile instead.

```powershell
java -jar (Join-Path $repo 'services\core-api\target\core-api-0.1.0-SNAPSHOT.jar')
```

Start the web app in another terminal and open [http://localhost:5173](http://localhost:5173).

```powershell
Set-Location -LiteralPath (Join-Path $repo 'apps\web')
npm.cmd run dev -- --host localhost --port 5173 --strictPort
```

Sign in for PostgreSQL-backed tasks or choose **Use browser-only tasks** to work in the current browser profile without an account. The backend binds to `127.0.0.1:8080`. The frontend uses `http://localhost:8080` so both origins are on the same site for the session cookie.

## Authentication and roles

- Registration creates `USER` accounts. Email is trimmed, lowercased, and unique. Passwords require 15 characters minimum and 72 UTF-8 bytes maximum. BCrypt uses cost 12.
- Login rotates the session ID and CSRF token. Sessions expire after 30 minutes of inactivity or eight hours absolute. Logout invalidates the session. Account status and permissions are checked on private requests.
- The cookie is `HttpOnly` and `SameSite=Strict`. Browser writes require a session-bound CSRF header, including registration, login and logout. No credentials are stored in browser storage. CORS permits `http://localhost:5173`; public status requests omit credentials.
- Process-wide limits allow 10 login attempts per minute and five registrations per ten minutes. Restarting clears in-memory sessions and rate counters.
- The default profile returns 503 for account and task APIs. The database profile requires PostgreSQL at startup so Flyway can migrate and Hibernate can validate the schema.

| Role | Permissions |
| --- | --- |
| USER | Own tasks and activity through `TASK_ACCESS`, own session timing through `SESSION_READ` |
| ADMIN | USER permissions and the latest security events through `AUDIT_READ` |
| OWNER | ADMIN permissions and explicit claims of unowned legacy tasks |

Every role uses the same account isolation. There is no HTTP role-management endpoint. Future definitions are `FILE_READ`, `FILE_WRITE`, `FILE_DELETE`, `BROWSER_READ`, `BROWSER_ACTION`, `COMPUTER_CONTROL`, `COMMAND_EXECUTION`, `CODE_EXECUTION`, `EXTERNAL_API_ACCESS`, and `AGENT_EXECUTION`. An approval begins as `PENDING` and may become `APPROVED`, `REJECTED`, `EXPIRED` or `CANCELLED`. The internal service checks the requesting user, exact capability, action, target, risk, and expiry before atomically consuming an approval once. Phase 5 exposes no approval execution API.

Local HTTP uses a cookie without the `Secure` attribute. Cookies are shared across ports on the same hostname, so the local machine and browser profile must be trusted. A future non-local deployment must require HTTPS, set `SHADOW_SESSION_SECURE=true`, and explicitly configure the deployment origin. Sessions and rate limits are local to one process. Account recovery, email verification, MFA, multi-device session management and tamper-evident audit retention are outside this phase.


## Initialize the owner once

1. Start with the database profile. Register a dedicated account yourself and sign into it.
2. Open **Shadow Security** and copy the **Account ID** of that account.
3. Use an existing local database operator account to run the script. At the prompt, enter the verified UUID of the account you control.

```powershell
psql.exe -h 127.0.0.1 -p 5433 -d shadow_os -U (Read-Host 'Local database operator role') -W -f (Join-Path $repo 'services\core-api\scripts\bootstrap-owner.sql')
```

The script records initialization, grants `OWNER`, and inserts `OWNER_INITIALIZED` in one transaction. Success prints the owner UUID. Repeat runs affect zero rows. Sign out and back in to refresh the profile. Preserve the initialization record when restoring backups.

## API

Paths are relative to `/api/v1`. Timestamps are ISO 8601 and identifiers are UUIDs. JSON bodies use `Content-Type: application/json`. Keep the session cookie and send the CSRF header returned by `GET /auth/csrf` on writes. Get a fresh token after login or logout.

| Method and path | Request | Success |
| --- | --- | --- |
| GET /auth/csrf | No body | 200 with `headerName` and masked `token` |
| POST /auth/register | `{"email":"person@example.test","password":"<15 or more characters>"}` | 201 with profile |
| POST /auth/login | Same JSON fields as registration | 200 with `id`, `email`, `roles`, `permissions` |
| POST /auth/logout | Empty body | 204 |
| GET /auth/me | Signed-in session | 200 with profile |
| GET /security/permissions | Signed-in session | 200 with granted permissions and future definitions |
| GET /security/sessions | `SESSION_READ` | 200 with current session timing |
| GET /security/audit-logs | `AUDIT_READ` | 200 with up to 100 recent events |
| POST /security/legacy-tasks/{id}/claim | Initialized owner and `{"recipientId":"<verified account UUID>"}` | 204 |
| GET /health | Public | 200 when ready, 503 otherwise |
| GET /system/status | Public | 200 with backend, AI engine and database status |
| GET /modules | Optional `name` | 200 with module metadata |
| GET /tasks | Optional `search`, `completed`, `page`, `size` | 200 with task page |
| GET /tasks/{id} | Task UUID in path | 200 with task |
| POST /tasks | `{"title":"Review notes"}` | 201 with task and Location header |
| PATCH /tasks/{id} | `{"title":"Review draft","completed":true}` with either or both fields | 200 with task |
| DELETE /tasks/{id} | Task UUID in path | 204 |
| GET /activity | Optional `page`, `size` | 200 with activity page |
| POST /tasks/import | `{"tasks":[{"sourceId":"fe8fef56-27df-44ea-931e-98c230a0cf6f","title":"Review notes","completed":false}]}` | 200 with imported and skipped counts |

Task and activity APIs require `TASK_ACCESS` and use the account from the session. Page starts at zero and size is 1–100 with a default of 20. Imports accept 1–100 tasks in one transaction. Deduplication is per account.

Errors use `application/problem+json`. Expect 400 for invalid fields, 401 for failed authentication or missing sessions on private reads, 403 for denied access or CSRF, 404 for inaccessible or missing task records, 409 for duplicate registration, 429 for rate limiting, and 503 for unavailable persistence.

## Migrate and recover legacy tasks

Flyway V1–V3 stay as applied. V4 creates the security tables and seeds roles and permissions. V5 adds nullable ownership fields to tasks and activity, and a separate per-account import ledger.

A trusted operator can inventory unowned tasks with the query below. Review each task and its intended recipient with the initialized owner. The owner submits the claim endpoint with the reviewed UUIDs and a valid session and CSRF token. The claim assigns the task and linked unowned activity in one audited transaction. A recipient must be active.

```sql
SELECT id, title, created_at FROM tasks WHERE owner_id IS NULL ORDER BY created_at, id;
SELECT installed_rank, version, description, success
FROM flyway_schema_history ORDER BY installed_rank;
```

Unlinked legacy activity and old import markers remain quarantined. The old import ledger lacks an account-to-task mapping, so an import can duplicate a recovered task. Compare the import preview with the recovered tasks first. If a task was assigned incorrectly, use the security audit event and backup to guide an authorized database correction. The HTTP API only claims unowned rows.

From the signed-in owner's Shadow OS browser tab, run the following after verifying the task and recipient UUIDs.

```js
const base = 'http://localhost:8080/api/v1'
const taskId = '<reviewed task UUID>'
const recipientId = '<verified recipient UUID>'
const csrf = await fetch(base + '/auth/csrf', { credentials: 'include' })
if (!csrf.ok) throw new Error('Could not get CSRF token')
const { headerName, token } = await csrf.json()
const response = await fetch(base + '/security/legacy-tasks/' + encodeURIComponent(taskId) + '/claim', {
  method: 'POST',
  credentials: 'include',
  headers: { [headerName]: token, 'Content-Type': 'application/json' },
  body: JSON.stringify({ recipientId }),
})
console.log(response.status)
```

## Verify locally

Use a disposable database named `shadow_os_phase5_test` at `127.0.0.1` with a test role that can create schemas in that database. Maven gates database integration tests on that exact database name.

```powershell
Set-Location -LiteralPath (Join-Path $repo 'services\core-api')
$env:SHADOW_TEST_DB_URL = 'jdbc:postgresql://127.0.0.1:5433/shadow_os_phase5_test'
$env:SHADOW_TEST_DB_USERNAME = Read-Host 'Isolated test database role'
try {
    $env:SHADOW_TEST_DB_PASSWORD = [System.Net.NetworkCredential]::new('', (Read-Host 'Isolated test database password' -AsSecureString)).Password
    mvn.cmd -U '-Dmaven.repo.local=.m2' clean verify
} finally {
    Remove-Item Env:SHADOW_TEST_DB_PASSWORD -ErrorAction SilentlyContinue
}
```

```powershell
Set-Location -LiteralPath (Join-Path $repo 'apps\web')
npm.cmd run build
npm.cmd run lint
npm.cmd run test
```

1. Confirm database status is `UP` and the real database's Flyway history shows successful versions 1 through 5.
2. Register two disposable accounts. In separate browser profiles, verify they receive `USER`, reload to restore a signed-in session, and check that the session cookie is HttpOnly and SameSite Strict. Check localStorage for absence of credentials.
3. Create a disposable task in one account. Verify another account omits it from its task and activity pages and receives 404 for a direct read. Submit a write without CSRF and expect 403. An ordinary account should receive 403 for audit logs.
4. Rename, complete, reopen, search for and filter the disposable task. Restart the API, sign in again and verify the task persists. Delete it and confirm its activity remains. Import a disposable browser task twice and check that the second attempt skips it.
5. Sign out and verify private reads return 401 and protected routes return to sign-in. Start the default backend to verify private APIs return 503. In the same browser, open `/local` to verify the original browser task is still available.

Live browser writes, Flyway history on the existing application database, and restart persistence remain pending Phase 4 checks.
## Phase 6.5.1 AI gateway

Browser clients use the Core API session and CSRF protection. The Core API sends the service credential directly to the loopback AI Engine for chat. Ollama runs local inference. The Command Center displays AI Engine health. Chat is available through the API.

| Core API environment variable | Default | Meaning |
| --- | --- | --- |
| `SHADOW_AI_ENABLED` | `false` | Enables local AI discovery and generation. |
| `SHADOW_AI_BASE_URL` | `http://127.0.0.1:8000` | The AI Engine origin. Only the exact IPv4 and IPv6 loopback literals on HTTP port 8000 are accepted. Python currently binds to IPv4. |
| `SHADOW_AI_SERVICE_TOKEN` | Unset | Required when enabled. Supply the same token privately to Java and Python through their process environments. Use a high-entropy printable ASCII token without spaces. |
| `SHADOW_AI_CONNECT_TIMEOUT` | `3s` | Time allowed to connect, up to 10 seconds. |
| `SHADOW_AI_REQUEST_TIMEOUT` | `220s` | Total AI Engine exchange deadline for generation, up to 330 seconds. Include enough time for Python model discovery and its generation deadline. |
| `SHADOW_AI_DEFAULT_PROVIDER` | `ollama` | The only provider accepted by the gateway. |
| `SHADOW_AI_DEFAULT_MODEL` | `qwen2.5:0.5b` | Model used when the caller omits one. Python requires it to be installed and allowlisted. |

Keep `SHADOW_AI_CLOUD_ENABLED=false` and `SHADOW_AI_PRIVACY_MODE=true` in the AI Engine environment. The Java gateway accepts Ollama only, and discovery asks Python for local metadata only. Installing `llama3.1:8b` leaves it ineligible for generation under the default Python allowlist.

All five routes require a signed-in session. Both POST routes also require the session's `X-CSRF-TOKEN` from `GET /api/v1/auth/csrf`.

| Route under `/api/v1/ai` | Result |
| --- | --- |
| `GET /status` | Gateway status and configured provider and model defaults. |
| `GET /providers` | Ollama discovery status. |
| `GET /models` | Installed local models with an independent `generation_allowed` flag from Python. |
| `POST /chat` | Assistant message, request ID, completion status, finish reason and usage when available. |
| `POST /chat/stream` | SSE `start`, `delta`, and terminal `done` or `error` events. Before the first event, failures are JSON HTTP errors. |

Send JSON such as `{"messages":[{"role":"user","content":"Hello"}],"options":{"max_tokens":64}}`. Optional request fields are `provider`, `model` and `options`. Conversations accept up to 32 user or assistant messages, must end with a user message and have a combined 16 KiB UTF-8 content limit. The gateway accepts one generation at a time across both chat routes. Python applies its own model and generation limits.

`GET /api/v1/system/status` reports AI Engine status as `NOT_CONFIGURED`, `AVAILABLE`, `UNAVAILABLE` or `DEGRADED`. Java checks Python health and its local provider status with short deadlines and briefly caches the result. The health probe does not validate the service token or run inference.

Read streaming responses with a CSRF-protected POST using an incremental client such as Fetch. Treat a closed connection without `done` or `error` as interrupted. A failed downstream write closes the upstream response. A disconnect while waiting for the first event or during a quiet period can remain undetected until the next write or the upstream deadline. Servlet socket writes remain subject to container and network behavior. Canceling the HTTP exchange does not guarantee that Ollama stops computing immediately. The gateway does not retry generation.

Browser verification still outstanding after a real logout includes cross-tab logout and preservation of browser-only task data.
