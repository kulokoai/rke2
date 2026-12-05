# gbox2 + VS Code on Windows 11 (air-gapped LAN)

The RAG stack (Qdrant, Ollama, DeepSeek, ingest) runs on the **Ubuntu appliance** on your LAN.

**Model policy: all configured LLMs remain available in chats. VS Code appliance connections default to DeepSeek on the appliance.** This is a connection/profile preference, not a restriction on the model catalog or a change to the appliance web-chat default.

There are two independent connections:

- **Chat inference:** `https://ollama.rag.local:7443` → appliance Ollama → DeepSeek.
- **Optional RAG tools:** `https://query.rag.local:7443` → developer API, via `gbox2-mcp`.

No public model service is required. Other configured providers remain selectable; choosing a cloud model sends its chat context (including supplied tool results) to that provider. For air-gapped/sensitive work, explicitly select appliance DeepSeek and LAN-only tools.

| Item | Value |
|------|--------|
| RAG tools / web URL | `https://query.rag.local:7443` |
| Ollama inference URL | `https://ollama.rag.local:7443` |
| VS Code default model | `deepseek-coder-v2:16b-lite-instruct-q4_K_M` (verify installed tag) |
| Hostnames | `query.rag.local`, `ollama.rag.local` |
| Router | TCP **7443** → appliance HTTPS **443** |
| Windows install kit | `C:\gbox2\` |
| RAG API auth | `Authorization: Bearer` + per-developer `gbox2_` key; not an Ollama key |

**Do not run `npm install` or `deploy.sh` on Windows.** Copy prebuilt files from the Ubuntu server.

---

## Choose a path

| Path | What you use | Internet on PC | Best for |
|------|----------------|----------------|----------|
| **1 — Web UI + PowerShell** | Browser + optional VS Code extension for health test | None for RAG | **Default for air-gap** |
| **2 — VS Code + appliance DeepSeek** | VS Code Chat + LAN DeepSeek; optional MCP | None for inference; install media prepared beforehand | Developers using appliance inference in the editor |

**Path 1** does not need Node.js or `mcp.json`.

**Path 2** uses DeepSeek on the appliance. Node.js on Windows is needed only for optional `gbox2-mcp` tools. MCP supplies tools, not a chat model. Agent mode requires actual tool-calling support from the model; plain DeepSeek chat does not require MCP.

**DeepSeek-only route:** administrator completes **A3–A3.1**; developer completes **B3–B5**, then **C2**. Skip developer keys, Node.js, the gbox2 extension, and MCP unless retrieval tools are wanted. PowerShell examples using `-MaskInput` require PowerShell 7.

---

# Section A — Administrator (Ubuntu appliance)

Run commands from the **gbox2 repository root** (directory containing `auto/` and `release/`).

## A1. Deploy

```bash
cd auto
GBOX_WINDOWS_HOST_IP=192.168.40.1 ./deploy.sh
cd ..
```
Replace the example IP with the router/appliance address Windows uses. If omitted, deployment uses the appliance's first IP; verify this in `release/vscode/SETUP-NOTES.txt`.

Verify:

```bash
ls -la release/vscode/gbox2-vscode.vsix
ls -la release/vscode/gbox2-mcp/dist/index.js
ls -la release/vscode/gbox2-mcp/node_modules
ls -la auto/tls.crt
```

Deployment creates a private CA name-constrained to `rag.local` and a server certificate covering all six local ingress hostnames, and stores that chain in `rag/rag-tls` when the secret is absent. A secret that does not include a CA certificate is replaced with this CA. `auto/tls.crt` is the CA public certificate (the file Windows imports into Trusted Root), not the server leaf. Other existing secrets are left in place. Private keys are never included in the kit. Invalid, expired, or wrong-host certificates stop deployment; have your administrator repair the secret before rerunning.

`SKIP_VSCODE_ARTIFACTS=1` skips artifact builds and kit packaging, but still provisions TLS and exports `auto/tls.crt`.

## A2. Windows install kit (Ubuntu server only)

After a successful deployment, **`release/vscode/` is the complete Windows kit**. No manual certificate export or separate assembly is needed. From the repository root:

```bash
ls -l release/vscode/tls.crt
ls -l release/vscode/SETUP-NOTES.txt
ls -l release/vscode/windows-trust-rag-tls.ps1
```

Review the generated `SETUP-NOTES.txt` per **A3**. Copy the contents of `release/vscode/` to USB or a file share, then to `C:\gbox2\`.

Files from the server (after **B1** copy to the PC):

```text
C:\gbox2\gbox2-vscode.vsix
C:\gbox2\tls.crt
C:\gbox2\SETUP-NOTES.txt
C:\gbox2\windows-trust-rag-tls.ps1
C:\gbox2\gbox2-mcp\dist\index.js
C:\gbox2\gbox2-mcp\node_modules\
C:\gbox2\gbox2-mcp\package.json
```

Windows-only installers (Node.js, VS Code) are **not** on the Ubuntu server. Developers add those per **B2** when needed.

## A3. `SETUP-NOTES.txt`

Line 1 is copied verbatim into Windows `hosts` (router LAN IP, spaces, `query.rag.local`).  
Line 2 blank. Line 3:

```text
https://query.rag.local:7443
```

For Path 2, manually add line 4 before distributing the kit: repeat the IP from line 1, then `ollama.rag.local` (two fields, same format as line 1). The kit generator currently writes only the query hostname.

Confirm router **TCP 7443** → appliance **TCP 443**, with TCP passthrough preserving TLS SNI and HTTP host for both names. `auto/30-ingress.yaml` routes `ollama.rag.local` to the Ollama ClusterIP service on port 11434. Do not use plain HTTP or expose 11434 publicly.

`auto/tls.crt` is the CA. It must show `CA:TRUE`. The server certificate in `rag/rag-tls` must cover **both** hostnames. On Ubuntu:

```bash
openssl x509 -in auto/tls.crt -noout -subject -ext basicConstraints
sudo k3s kubectl -n rag get secret rag-tls -o jsonpath='{.data.tls\.crt}' | base64 -d > /tmp/rag-tls.crt
openssl verify -trusted auto/tls.crt -partial_chain -purpose sslserver \
  -verify_hostname ollama.rag.local /tmp/rag-tls.crt
```

Have the administrator fix expired/mismatched certificates through the normal certificate procedure and rebuild the kit; do not disable certificate verification.

### A3.1. Verify/install DeepSeek on the appliance

On Ubuntu:

```bash
kubectl -n rag get pods -l app=ollama
kubectl -n rag exec deployment/ollama -- ollama list
kubectl -n rag exec deployment/ollama -- ollama show deepseek-coder-v2:16b-lite-instruct-q4_K_M
```

This full tag is the code-model default in `auto/custom.conf.example`. Use the exact installed tag if your deployment overrides it; do not assume the short `deepseek-coder-v2` alias exists.

If missing, on an appliance approved for temporary registry access:

```bash
kubectl -n rag exec deployment/ollama -- ollama pull deepseek-coder-v2:16b-lite-instruct-q4_K_M
```

For an air-gapped appliance, import the model through the approved offline model-distribution procedure instead. Windows needs neither a local Ollama server nor a model download.

**Access boundary:** the current Ollama ingress has no developer-key authentication middleware. Restrict it to approved developer networks/VPN clients or put an authenticated proxy in front. A `gbox2_` key protects the RAG API, not Ollama. Direct inference does not apply Kuloko retrieval clearance/compartment controls; do not use it to bypass document permissions.

## A4. API key per developer

1. `https://query.rag.local:7443` → admin → **VS Code API Keys** → **Create API Key**
2. Send full `gbox2_` key once, securely
3. **Revoke** when they leave

Do not print bootstrap secrets into terminals or distribute a shared bootstrap key to developers.

---

# Section B — All developers (common)

## B1. Copy kit to `C:\gbox2\`

```powershell
Test-Path C:\gbox2\gbox2-vscode.vsix
Test-Path C:\gbox2\tls.crt
Test-Path C:\gbox2\SETUP-NOTES.txt
Test-Path C:\gbox2\gbox2-mcp\dist\index.js
Test-Path C:\gbox2\gbox2-mcp\node_modules
```

All must return `True`.

## B2. Windows-only install files (not from Ubuntu)

`deploy.sh` does **not** build these. They are **not** on the appliance USB kit from **A2**. On a Windows PC that may use the internet once, download and place files in `C:\gbox2\`, then use USB or IT push for other air-gapped PCs.

### Node.js LTS (Path 2 only)

1. Open https://nodejs.org/
2. Download **Windows Installer (.msi)** — **64-bit**, **LTS**
3. Save as:

```text
C:\gbox2\nodejs-lts-x64.msi
```

4. Verify:

```powershell
Test-Path C:\gbox2\nodejs-lts-x64.msi
```

### Visual Studio Code installer (if VS Code not already installed)

1. Open https://code.visualstudio.com/Download
2. Download **Windows** → **System Installer** (64-bit)
3. Save as:

```text
C:\gbox2\VSCodeSetup-x64.exe
```

## B3. Install Visual Studio Code

1. If VS Code is not installed: run `C:\gbox2\VSCodeSetup-x64.exe` from **B2**, or use IT’s VS Code package.
2. **Help → About** → use a current, IT-approved stable build supporting BYOK/custom model endpoints and MCP. The gbox2 extension's `1.96` minimum alone does not guarantee these chat features.
3. Prepare any required chat/model-provider extension VSIX files on a connected staging PC and transfer them with the kit. Check their version requirements; the gbox2 VSIX is not a model provider.
4. Keep existing model providers available. Current VS Code BYOK chat does not require a GitHub account or Copilot subscription; older builds may differ. Do not sign in to a cloud service merely to repair an outdated offline setup.

## B4. Hosts file

1. Notepad **as Administrator** → `C:\Windows\System32\drivers\etc\hosts`
2. Append **line 1** from `C:\gbox2\SETUP-NOTES.txt`
3. For Path 2, append the administrator's `ollama.rag.local` line too
4. `ping query.rag.local` → IP must match line 1

## B5. Trust TLS

Administrator PowerShell:

```powershell
certutil -addstore -f Root C:\gbox2\tls.crt
```

Open `https://query.rag.local:7443` — no certificate warning.

For Path 2, also open `https://ollama.rag.local:7443/api/tags` — JSON, no certificate warning. Windows and Node.js trust can differ. Before starting VS Code from PowerShell:

```powershell
$env:NODE_EXTRA_CA_CERTS = 'C:\gbox2\tls.crt'
code .
```

Close **all** VS Code processes first so the new environment is inherited. To persist for your Windows user:

```powershell
[Environment]::SetEnvironmentVariable('NODE_EXTRA_CA_CERTS', 'C:\gbox2\tls.crt', 'User')
```

Restart VS Code and terminals afterwards. Never use `NODE_TLS_REJECT_UNAUTHORIZED=0` or disable strict SSL.

## B6. Test API

For optional RAG tools only; not required for direct DeepSeek chat.

```powershell
$base = "https://query.rag.local:7443"
$env:GBOX_API_KEY = Read-Host "Paste gbox2 API key from administrator" -MaskInput
$headers = @{ Authorization = "Bearer $env:GBOX_API_KEY" }
Invoke-RestMethod -Uri "$base/api/v1/rag/code/health" -Headers $headers
```

Expect `ok : True`. Do not print the key or save it in tracked files.

## B7. Install gbox2 extension (optional but useful)

VS Code → Extensions → **…** → **Install from VSIX…** → `C:\gbox2\gbox2-vscode.vsix`

The test requires **gbox2: Configure connection** first. Enter `https://query.rag.local:7443` explicitly (the extension default omits 7443), then the developer key. Afterwards **gbox2: Test connection** should report OK.

**Caution:** Configure connection overwrites workspace `.vscode/mcp.json` and writes the key there in plaintext. Back up/merge existing servers first. Prefer the password-input configuration in **C4**, and skip these configure/test commands if you do not want a workspace-stored key. Installing the VSIX neither registers DeepSeek nor selects the chat model.

---

# Path 1 — Web UI + PowerShell (recommended air-gap)

No Node.js. No MCP. All inference and retrieval stay on the appliance.

## P1. Web UI

1. Browser → `https://query.rag.local:7443`
2. Log in
3. **Upload → Code** to index source files
4. **Query** tab for questions (same RAG pipeline as the API)

## P2. PowerShell search

```powershell
$base = "https://query.rag.local:7443"
$env:GBOX_API_KEY = Read-Host "Paste gbox2 API key" -MaskInput
$h = @{ Authorization = "Bearer $env:GBOX_API_KEY"; "Content-Type" = "application/json" }
$body = '{"query":"upload validation","top_k":10}'
Invoke-RestMethod -Uri "$base/api/v1/rag/code/search" -Method POST -Headers $h -Body $body
```

## P3. PowerShell full RAG answer

```powershell
$body = '{"query":"How does upload validation work?","top_k":30,"chat_model":"deepseek-coder-v2:16b-lite-instruct-q4_K_M"}'
Invoke-RestMethod -Uri "$base/api/v1/rag/code/query" -Method POST -Headers $h -Body $body
```

May take several minutes. The installed developer API must accept the selected full model tag; see the release compatibility note in **C8**.

**Path 1 done.** Continue to **C2** if you also want direct DeepSeek chat in VS Code.

---

# Path 2 — VS Code Chat defaulting to appliance DeepSeek

Complete **C2** for DeepSeek chat. **C1** and **C3–C8** are needed only for optional MCP tools. Model inference and RAG tools must be tested independently.

## C1. Install Node.js LTS

One-time on Windows. Runs `gbox2-mcp` only. Complete **B2** (Node.js) first so this file exists:

```text
C:\gbox2\nodejs-lts-x64.msi
```

1. Confirm:

```powershell
Test-Path C:\gbox2\nodejs-lts-x64.msi
```

If `False`, complete **B2** (Node.js) and copy `nodejs-lts-x64.msi` to `C:\gbox2\`.

2. Double-click `C:\gbox2\nodejs-lts-x64.msi` (or run from PowerShell):

```powershell
Start-Process -FilePath C:\gbox2\nodejs-lts-x64.msi -Wait
```

3. In the installer: accept defaults; leave **Add to PATH** enabled; finish.
4. Close all PowerShell and VS Code windows.
5. New PowerShell:

```powershell
node -v
(Get-Command node).Source
```

Expected path: `C:\Program Files\nodejs\node.exe`

If `node` is not recognized, reboot Windows and repeat step 5.

## C2. Configure DeepSeek inference and the VS Code default

### C2.1. Test Windows-to-appliance inference

Run in PowerShell 7 after **A3**, **B4**, and **B5**:

```powershell
$ollama = 'https://ollama.rag.local:7443'
$model = 'deepseek-coder-v2:16b-lite-instruct-q4_K_M'
Test-NetConnection ollama.rag.local -Port 7443
$tags = Invoke-RestMethod -Uri "$ollama/api/tags"
$tags.models | Select-Object name, size
if ($model -notin $tags.models.name) { throw "Ask the administrator to install or confirm the DeepSeek tag: $model" }
$showBody = @{ model = $model } | ConvertTo-Json
$info = Invoke-RestMethod -Uri "$ollama/api/show" -Method Post -ContentType 'application/json' -Body $showBody
$info.capabilities
$body = @{
    model = $model
    messages = @(@{ role = 'user'; content = 'Reply with: appliance DeepSeek connection OK' })
    stream = $false
    max_tokens = 80
} | ConvertTo-Json -Depth 5
$reply = Invoke-RestMethod -Uri "$ollama/v1/chat/completions" -Method Post -ContentType 'application/json' -Body $body -TimeoutSec 600
$reply.model
$reply.choices[0].message.content
```

`$reply.model` should identify the installed DeepSeek model; its prose alone is not proof of identity. First load may take minutes. Do not send the RAG developer key to Ollama.

### C2.2. Add DeepSeek to VS Code

1. Open **Chat** → model picker → **Manage Language Models**, or **Ctrl+Shift+P → Chat: Manage Language Models**.
2. Choose **Add Models → Custom Endpoint** (called **OpenAI Compatible** in some versions). This uses Ollama's compatible API; it does not contact OpenAI.
3. Name the provider group **Appliance DeepSeek**.
4. Enter the exact installed model ID from **C2.1**. For a **full chat-completions URL**, use `https://ollama.rag.local:7443/v1/chat/completions`. If the UI asks for an API **base URL**, use `https://ollama.rag.local:7443/v1`.
5. Current VS Code opens `chatLanguageModels.json` for custom endpoints. Add this provider object to the existing array; **do not replace other providers**:

```json
{
  "name": "Appliance DeepSeek",
  "vendor": "customendpoint",
  "apiType": "chat-completions",
  "models": [
    {
      "id": "deepseek-coder-v2:16b-lite-instruct-q4_K_M",
      "name": "DeepSeek Coder V2 - Appliance",
      "url": "https://ollama.rag.local:7443/v1/chat/completions",
      "toolCalling": false,
      "vision": false,
      "maxInputTokens": 3072,
      "maxOutputTokens": 1024
    }
  ]
}
```

These conservative token limits fit a 4096-token runtime context. Have the administrator confirm the actual Ollama context allocation before raising their sum; the advertised model maximum is not the allocated context. This baseline deliberately does **not** claim tools or vision support.

Stock Ollama ingress requires no API key. Leave it unset if allowed; if the client insists on a value, use a nonsecret placeholder such as `ollama`. For an authenticated proxy, use its separate credential through secure key-entry UI, not a `gbox2_` key or tracked JSON.

Alternatively, use the **official Ollama model-provider extension** and set its server endpoint to `https://ollama.rag.local:7443`, not `localhost:11434`. Follow that extension's version-specific settings/documentation. The built-in Ollama provider is deprecated in current VS Code. Either method must use the appliance, not a Windows-local server.

### C2.3. Default to DeepSeek without removing other models

1. Optionally create a dedicated VS Code profile named **Appliance DeepSeek** to separate this preference from other work. Keep/copy the existing model-provider configurations into that profile.
2. Open a **Local** chat session where that target is offered. Start in **Ask** mode and explicitly select **DeepSeek Coder V2 - Appliance** from the **Appliance DeepSeek** group.
3. Pin this model at the top of the picker. Leave all other configured LLMs visible/selectable in **Manage Language Models**. Do not disable providers or alter the appliance's model catalog.
4. Use DeepSeek as the default working selection for appliance connections. Do **not** select **Auto**, which is not a promise to use appliance DeepSeek. Verify the model on each new chat, workspace reopen, or profile change: selection persistence varies by version, and pinning alone does not enforce a default.
5. In Settings, set **Chat: Utility Model** (`chat.utilityModel`) and **Chat: Utility Small Model** (`chat.utilitySmallModel`) to the appliance model where supported. Use the UI model selector rather than guessing internal IDs. This covers supported title/utility tasks, not inline completions or semantic indexing.
6. Send a short question and verify a response. Check the selected provider/URL and, if needed, appliance logs: `kubectl -n rag logs deployment/ollama --since=5m`. Confirm it still works with public internet disconnected but LAN access retained.

This establishes an explicit profile/session preference, not an implemented organization-wide enforced default. It changes no application code and must not silently fall back to a cloud model if the appliance is unavailable.

### C2.4. Agent/MCP tool-calling limitation

DeepSeek-Coder-V2 must not be assumed to support native Ollama tools. Check **C2.1**: unless the installed model advertises `tools` and passes a real tool-call test, keep `toolCalling: false` and use **Ask** mode. Do not set the flag to `true` just to expose the model in Agent mode.

For retrieval without tools, run **P2** and attach permitted search results to the DeepSeek conversation. If Agent/MCP orchestration is required, explicitly choose an administrator-approved, appliance-hosted model with verified tools support. This is a visible per-task override, not a replacement for the DeepSeek preference. All other chat models remain available.

If model management/custom endpoints are unavailable, update the approved VS Code/chat components from offline media or use **Path 1**. A cloud sign-in prompt is not an appliance dependency.

## C3. Open project folder

**File → Open Folder…** → your repository.

## C4. Create `mcp.json`

In the project from **C3**, create `.vscode/mcp.json` with this content. Merge the server and input into any existing configuration rather than overwriting other servers:

```json
{
  "inputs": [
    {
      "id": "gbox2-api-key",
      "type": "promptString",
      "description": "Per-developer gbox2 API key",
      "password": true
    }
  ],
  "servers": {
    "gbox2": {
      "type": "stdio",
      "command": "C:/Program Files/nodejs/node.exe",
      "args": ["C:/gbox2/gbox2-mcp/dist/index.js"],
      "env": {
        "GBOX_BASE_URL": "https://query.rag.local:7443",
        "GBOX_API_KEY": "${input:gbox2-api-key}",
        "NODE_EXTRA_CA_CERTS": "C:/gbox2/tls.crt"
      }
    }
  }
}
```

Confirm the Node path with `(Get-Command node).Source` and adjust if different. VS Code prompts for the key; its literal value is not saved in this file. Use the Local chat target: Agent Host sessions may not forward servers requiring interactive input.

**Ctrl+Shift+P** → **Developer: Reload Window**

## C5. Start MCP server

**Ctrl+Shift+P** → **MCP: List Servers** → **gbox2** → **Start** → **Trust** → status **Running**

## C6. Enable gbox2 tools in VS Code Chat

1. **Ctrl+Shift+P** → **Chat: Open Chat**
2. Mode: **Agent**
3. Pick a verified **tool-capable LAN model**; see **C2.4**. Plain DeepSeek-Coder-V2 may not appear here
4. **Ctrl+Shift+P** → **Chat: Open Customizations** → **MCP Servers** → **gbox2** On
5. Enable `gbox2_code_health`, `gbox2_code_search`, `gbox2_code_ask`, `gbox2_code_documents`
6. Chat input → **Tools** → enable under **gbox2**

## C7. Verify

```text
Call only the tool gbox2_code_health. Paste the full JSON from the tool. Do not answer from memory.
```

Must show tool call + `"ok": true`. Compare to **B6**.

## C8. Daily use (Chat)

| Task | Message |
|------|---------|
| Health | `Call only gbox2_code_health and paste the JSON.` |
| Search | `Use gbox2_code_search for upload validation with top_k 10.` |
| RAG | `Use gbox2_code_ask: How does upload validation work?` |
| Docs | `Use gbox2_code_documents` |

**Current implementation caveat:** `integrations/gbox2-mcp/src/client.ts` sends `chat_model: "14b"` for `gbox2_code_ask`, and its tool description identifies Qwen. Selecting DeepSeek in VS Code does **not** change that server-side model. Use direct DeepSeek chat (**C2**) plus search results when DeepSeek must compose the answer. Making this MCP tool default to DeepSeek requires a separate code change.

The installed release must also provide the developer API routes below. The current main ingress routes `/api` to `kuloko-api`; if health returns `404`, have the administrator verify developer-API support before continuing with MCP. Do not bypass authenticated routes by calling Node-RED directly.

---

# Section D — What runs where

```text
Windows PC                          Ubuntu appliance (LAN)
──────────                          ──────────────────────
Browser / PowerShell  ──HTTPS:7443──► query.rag.local (web/API)
VS Code gbox2-mcp     ──HTTPS:7443──► developer RAG API (if installed)
                                      ├── Qdrant rag-code
                                      ├── server-selected RAG model
                                      └── Node-RED ingest
VS Code Chat         ──HTTPS:7443──► ollama.rag.local
                                      └── selected appliance DeepSeek
```

| Data / compute | Location |
|----------------|----------|
| Code index, vectors | Appliance |
| DeepSeek chat inference | Appliance; no Windows-local Ollama needed |
| `gbox2-mcp` | Windows (Path 2 only) |
| Other configured chat models | Remain available; cloud use is an explicit selection, not the appliance default |

---

# Section E — Troubleshooting

| Symptom | Fix |
|---------|-----|
| UntrustedRoot | **B5**, Trusted Root |
| `401` | New key from admin |
| Forced Copilot sign-in | Use current BYOK/custom-endpoint chat in a Local session; update offline components or use Path 1 |
| MCP Stopped / node not found | **C1**, fix `command` in `mcp.json`, reload VS Code |
| No tool calls / DeepSeek absent in Agent mode | **C2.4**: use Ask or explicitly select a tool-capable LAN model |
| Empty search | Index code in web UI |
| Ollama DNS/TCP fails | **A3**, **B4**: second hosts entry, 7443 → 443 routing/firewall |
| Ollama TLS hostname error | Certificate must cover `ollama.rag.local`; query-only coverage is insufficient |
| Browser works but Node/MCP TLS fails | **B5**, `NODE_EXTRA_CA_CERTS`, fully restart VS Code; do not disable verification |
| Model not found | **A3.1**, **C2.1**: use the installed full tag, not an assumed alias |
| Chat-completions 404 | Use Ollama hostname, not query hostname; check full URL and avoid duplicate `/v1` |
| RAG health 404 | Installed developer API missing/incompatible; see **C8** |
| MCP answer uses Qwen | Known hardcoded `14b` in MCP client; see **C8** |
| Only Auto appears | Trust only a reviewed workspace; Restricted Mode limits the picker |
| New chat selects a different model | **C2.3**: reselect DeepSeek; pinning is not enforcement |

---

# Section F — Admin checklist

- [ ] **A1–A2** server kit on USB
- [ ] **A3** `SETUP-NOTES.txt` hosts line correct
- [ ] **A4** key issued
- [ ] Developer **B6** `ok : True`
- [ ] Optional MCP: **B2** `nodejs-lts-x64.msi` on each PC
- [ ] Path 2: both DNS names/TLS SANs verified; Ollama access restricted to approved LAN/VPN
- [ ] Path 2: **C2.1** returns DeepSeek model identity and a completion
- [ ] Path 2: **C2.3** DeepSeek selected/pinned; other models still selectable
- [ ] Optional MCP: **C7** health with a tool-capable model; Qwen caveat acknowledged
- [ ] Path 1: web UI works, if used

---

# Section G — HTTP API

Base: `https://query.rag.local:7443`  
Header: `Authorization: Bearer` + `gbox2_` key

| Method | Path |
|--------|------|
| GET | `/api/v1/rag/code/health` |
| POST | `/api/v1/rag/code/search` |
| POST | `/api/v1/rag/code/query` |
| POST | `/api/v1/rag/code/ingest` |
| GET | `/api/v1/rag/code/documents` |

Contract: `knowledge-repo/contracts/developer-api-v1.md`

## Reference documentation

- [VS Code language models and custom endpoints](https://code.visualstudio.com/docs/copilot/customization/language-models)
- [VS Code BYOK setup, including offline use](https://code.visualstudio.com/blogs/2026/06/18/byok-vscode)
- [VS Code MCP configuration](https://code.visualstudio.com/docs/copilot/customization/mcp-servers)
- [Official Ollama VS Code integration](https://docs.ollama.com/integrations/vscode)
