# Windows 11: connect VS Code to the appliance's existing DeepSeek service

## Scope

The Ubuntu appliance at **`192.168.50.186` is already built**. **K3s, Ollama, DeepSeek, and the Ollama ingress are already available.**

This document explains how to connect **Windows VS Code to that existing ingress**, and how that same VS Code window reaches the appliance **document register**. It does not ask you to rebuild or deploy the appliance, install a model, create a model alias, change K3s, run a port-forward, or create an SSH tunnel.

All commands below run on **Windows**, unless explicitly stated otherwise. This is an instruction document only; creating it has not configured VS Code or the appliance.

## Connection details

Use these values:

| Item | Value |
| --- | --- |
| Appliance IP | `192.168.50.186` |
| Ollama ingress hostname | `ollama.rag.local` |
| Ollama HTTPS URL | `https://ollama.rag.local` |
| HTTPS port | `443` (implicit in the URL) |
| OpenAI-compatible API base URL | `https://ollama.rag.local/v1` |
| Full Chat Completions URL | `https://ollama.rag.local/v1/chat/completions` |
| Expected existing model tag | `deepseek-coder-v2:16b-lite-instruct-q4_K_M` |
| Document register hostname | `query.rag.local` |
| Document register URL | `https://query.rag.local` |
| Document list | `GET https://query.rag.local/api/documents` |
| Document question | `POST https://query.rag.local/api/query` |

The model tag must be confirmed against the installed list in section 5. If the installed DeepSeek tag differs, use that exact installed tag in both the test and VS Code configuration.

**Use the hostname, not `https://192.168.50.186`.** K3s ingress routes by hostname, and the certificate must match that hostname.

Port `7443` was part of a different, router-forwarded setup. This guide connects directly to the existing ingress on **443**.

You do not need Ollama on Windows, a model download on Windows, Node.js, the gbox2 extension, a `gbox2_` key, or an MCP configuration for basic DeepSeek chat. Document access is separate and is covered in sections 12 and 13. It uses your Kuloko username on `https://query.rag.local`. It does not use a `gbox2_` key, port `7443`, or `/api/v1/rag/code/*`.

## 1. Open Windows PowerShell

1. Connect the Windows PC to the LAN or approved VPN that reaches `192.168.50.186`.
2. Click **Start**.
3. Type **PowerShell**.
4. Open **PowerShell**. Use the same window for the tests in sections 2–6 so their variables remain available.
5. Check the version:

```powershell
$PSVersionTable.PSVersion
```

PowerShell 7 is recommended. Windows PowerShell 5.1 also supports the basic unauthenticated tests below; the optional `-MaskInput` credential prompt requires PowerShell 7.

## 2. Confirm hostname resolution

Run:

```powershell
[System.Net.Dns]::GetHostAddresses('ollama.rag.local') |
    Select-Object IPAddressToString
```

Expected: **`192.168.50.186`**.

At the time this guide was revised, this workstation already resolved `ollama.rag.local` to `192.168.50.186`. If your PC gives that result, **skip the hosts-file changes** and continue to section 3.

### Only if the name does not resolve or resolves to the wrong IP

1. Click **Start**, type **Notepad**, right-click it, and select **Run as administrator**.
2. Approve the elevation prompt.
3. In Notepad, choose **File → Open**.
4. Browse to `C:\Windows\System32\drivers\etc`.
5. Change the file filter from **Text Documents** to **All Files**.
6. Open the file named **`hosts`**, with no extension.
7. Look for existing, uncommented entries containing `ollama.rag.local`. Lines beginning with `#` are comments and do not apply.
8. If an active entry already maps that hostname to `192.168.50.186`, leave it unchanged.
9. If an active entry maps it elsewhere, correct that hostname's mapping. Preserve mappings for other names unless they also need correcting.
10. If no active mapping exists, add:

```text
192.168.50.186  ollama.rag.local
```

11. Save the existing file. Do not save it as `hosts.txt`.
12. Close Notepad.
13. In PowerShell, run:

```powershell
ipconfig /flushdns
[System.Net.Dns]::GetHostAddresses('ollama.rag.local') |
    Select-Object IPAddressToString
```

Do not continue until the name resolves to the correct appliance.

## 3. Check the ingress port

Run:

```powershell
Test-NetConnection ollama.rag.local -Port 443
```

Expected:

- `RemoteAddress` is `192.168.50.186`.
- `RemotePort` is `443`.
- `TcpTestSucceeded` is `True`.

An unsuccessful ping does not by itself mean HTTPS is unavailable; the TCP result is the relevant test.

If the TCP test fails:

1. Confirm the PC is on the correct LAN/VPN.
2. Recheck section 2.
3. Ask the network administrator to check access from this PC to `192.168.50.186:443`.
4. Do not change the already-built appliance or VS Code model settings to compensate for a network failure.

## 4. Verify HTTPS certificate trust

1. Open Edge or Chrome.
2. Enter **`https://ollama.rag.local/api/tags`** in the address bar.
3. Press Enter.
4. The expected page is JSON containing a `models` list, with no certificate warning.
5. If it works, proceed to section 5. You do not need to import another certificate.

### Only if the browser reports an untrusted certificate

Obtain the appliance's **public trust certificate** from its administrator or existing Windows install kit. A copy may already be at **`C:\gbox2\tls.crt`**.

The file must be the approved certificate for this existing ingress:

- For the appliance's self-signed setup, this is the approved self-signed public ingress certificate.
- For a CA-issued setup, obtain the appropriate root CA and any required intermediate CA certificates from IT. Do not import an arbitrary server leaf certificate as a root.
- Never copy or import the appliance's private key.
- Confirm the certificate's fingerprint through a trusted source before trusting it. An old kit certificate may not match the current appliance.

For the standard self-signed setup:

1. Place the approved public PEM/Base-64 certificate at `C:\gbox2\tls.crt`. Create `C:\gbox2` in File Explorer if it does not exist.
2. In ordinary PowerShell, confirm the file exists:

```powershell
Test-Path 'C:\gbox2\tls.crt'
```

3. Expected: `True`.
4. Inspect the certificate:

```powershell
certutil -dump 'C:\gbox2\tls.crt'
```

5. Confirm its validity dates and that its Subject Alternative Name includes **`ollama.rag.local`**.
6. Have the administrator confirm its fingerprint is the approved one.
7. Import the approved self-signed trust certificate for the current Windows user:

```powershell
certutil -user -addstore Root 'C:\gbox2\tls.crt'
```

8. If Windows displays a trust confirmation, verify the certificate details before accepting.
9. Fully close and reopen the browser.
10. Open **`https://ollama.rag.local/api/tags`** again.

For CA-issued certificates, have IT install the approved root and intermediate chain into the correct Windows certificate stores instead.

**Do not click through certificate warnings, disable strict SSL, use `-SkipCertificateCheck`, or set `NODE_TLS_REJECT_UNAUTHORIZED=0`.** An expired or hostname-mismatched certificate needs to be corrected by the administrator.

### If Windows/browser trust works but VS Code still reports certificate errors

Some extension networking uses a Node.js trust path. Only if needed, use the approved PEM trust certificate/bundle:

1. Ensure `C:\gbox2\tls.crt` is the verified, current PEM certificate/bundle, not a private key or a binary DER export.
2. If `NODE_EXTRA_CA_CERTS` is already configured for other services, ask IT to preserve those trust certificates in a combined approved PEM bundle rather than overwriting that configuration.
3. Save your work and close **all** VS Code windows. Use Task Manager to confirm no `Code.exe` processes remain.
4. Open a fresh ordinary PowerShell window.
5. Run:

```powershell
$env:NODE_EXTRA_CA_CERTS = 'C:\gbox2\tls.crt'
code
```

6. If `code` is not recognized, ask IT to repair the Windows VS Code installation's **Add to PATH** option, then open a new PowerShell window and retry. Do not guess executable paths. After the user environment setting below is saved and you sign out/in, launching VS Code from Start is also suitable.
7. If the environment setting solves the trust error, you can persist it for your Windows user:

```powershell
[Environment]::SetEnvironmentVariable(
    'NODE_EXTRA_CA_CERTS',
    'C:\gbox2\tls.crt',
    'User'
)
```

8. After persisting it, sign out of Windows and sign in again so applications inherit the setting.

Do not change certificate settings if the connection already works.

## 5. Confirm the existing DeepSeek model

In the PowerShell window from section 1:

```powershell
$BaseUrl = 'https://ollama.rag.local'
$Headers = @{}
$Tags = Invoke-RestMethod -Uri "$BaseUrl/api/tags" -Headers $Headers -TimeoutSec 30
$Tags.models | Select-Object name, size
```

Expected: a list of models already installed on the appliance.

### Only if the existing ingress requires authentication

The repository's standard direct Ollama ingress does not use a `gbox2_` developer key. If your deployed ingress adds authentication, use the **existing ingress's** credential and method supplied by its administrator.

For an administrator-confirmed **Bearer-token** ingress, in PowerShell 7:

```powershell
$env:APPLIANCE_OLLAMA_TOKEN = Read-Host 'Enter the existing inference-ingress bearer token' -MaskInput
$Headers = @{ Authorization = "Bearer $env:APPLIANCE_OLLAMA_TOKEN" }
$Tags = Invoke-RestMethod -Uri "$BaseUrl/api/tags" -Headers $Headers -TimeoutSec 30
$Tags.models | Select-Object name, size
```

Do not print the token or place it in tracked files. If the ingress uses Basic auth, client certificates, or another method, obtain matching client instructions from IT; do not send a bearer token to an unrelated route.

### Select the exact installed model ID

1. Locate DeepSeek in the returned list.
2. Copy its exact `name`, including the tag after the colon.
3. For the repository's standard model, set:

```powershell
$Model = 'deepseek-coder-v2:16b-lite-instruct-q4_K_M'
```

4. If your installed name differs, replace the quoted string above with that exact name.
5. Check the selection:

```powershell
if ($Model -notin $Tags.models.name) {
    throw 'The selected tag is not in the appliance model list. Use the exact installed DeepSeek name.'
}
```

Do not run a model pull, create an alias, or change the appliance model configuration. You are connecting to the model that is already installed.

## 6. Test inference before setting up VS Code

First inspect the installed model:

```powershell
$ShowBody = @{ model = $Model } | ConvertTo-Json
$Info = Invoke-RestMethod -Uri "$BaseUrl/api/show" -Method Post -Headers $Headers -ContentType 'application/json' -Body $ShowBody -TimeoutSec 30
$Info.parameters
$Info.capabilities
```

Then make a small Chat Completions request:

```powershell
$Body = @{
    model = $Model
    messages = @(
        @{
            role = 'user'
            content = 'Reply with one short sentence confirming you received this test.'
        }
    )
    stream = $false
    max_tokens = 80
    temperature = 0.1
} | ConvertTo-Json -Depth 5

$Reply = Invoke-RestMethod -Uri "$BaseUrl/v1/chat/completions" -Method Post -Headers $Headers -ContentType 'application/json' -Body $Body -TimeoutSec 600
$Reply.model
$Reply.choices[0].message.content
```

Expected:

- Response metadata identifies the selected installed DeepSeek model.
- A short generated reply.

The first request can take several minutes if the appliance needs to load the model. Do not keep submitting duplicates while waiting.

Stop here if the API test fails. VS Code configuration cannot fix an incorrect hostname, untrusted certificate, missing authorization, incorrect model ID, or failed inference endpoint.

**Context note:** `/api/show` describes model configuration, not necessarily the currently allocated runtime context. Confirm the existing serving context with the appliance administrator. VS Code token limits do not set Ollama's runtime `num_ctx`. The repository's measurements show large memory differences between 4096-token and larger DeepSeek contexts; do not change appliance settings as part of this client guide.

If you entered a temporary bearer token and have finished PowerShell testing, remove it from this process:

```powershell
Remove-Item Env:APPLIANCE_OLLAMA_TOKEN -ErrorAction SilentlyContinue
$Headers = @{}
```

## 7. Open the correct VS Code Chat interface

1. Open the regular **Windows VS Code** application.
2. Use a local Windows window, not a Dev Container, WSL, or Remote-SSH session for this first test.
3. Select **Help → About** and check the version.
4. Use a current, IT-approved stable version supporting Custom Endpoint models. The workstation inspected for this guide has VS Code `1.141.0`.
5. Press **Ctrl+Shift+P**.
6. Type **Chat: Manage Language Models**.
7. If the command is available, select it and proceed to section 8.

### Only if Chat/model management is missing

1. Check that chat/AI features are enabled in your approved VS Code setup.
2. Open **Extensions** with **Ctrl+Shift+X**.
3. Check whether the official **GitHub Copilot Chat** component, published by **GitHub**, extension ID **`GitHub.copilot-chat`**, is available and enabled for your VS Code version.
4. If needed, install or enable the current IT-approved version and its required dependencies.
5. For an offline PC, obtain the compatible VSIX and any dependency VSIX files through IT on connected staging media.
6. To install a VSIX, open Extensions, select **… → Install from VSIX…**, select the file, and follow the prompts.
7. Reload VS Code when prompted.
8. Run **Chat: Manage Language Models** again.
9. If Custom Endpoint is unavailable, ask IT to update the approved VS Code/chat components or authorize bring-your-own-model use.

Current VS Code bring-your-own-model chat does not require a paid Copilot plan or GitHub sign-in. Installing a Microsoft/GitHub chat component is not the same as choosing a cloud inference provider.

The **gbox2**, **Claude Code**, and **Cline** panes are separate integrations. Use the standard VS Code **Chat** model management for DeepSeek. Use sections 12 and 13 when that chat also needs the appliance documents.

## 8. Add the existing appliance endpoint

1. Press **Ctrl+Shift+P**.
2. Select **Chat: Manage Language Models**.
3. Select **Add Models**.
4. Select **Custom Endpoint**.
5. Enter group/provider name: **Appliance DeepSeek**.
6. If asked for a model display name, enter **DeepSeek - Appliance**.
7. For an API key:
   - If the existing Ollama ingress does **not** require authentication, leave it empty if allowed; if the UI requires a value, enter **`ollama`**, a nonsecret placeholder ignored by the standard Ollama server.
   - If the existing ingress requires a bearer token, enter that real credential through the secure UI prompt. Keep VS Code's generated secret reference.
   - Do not use an OpenAI cloud key, DeepSeek cloud key, or `gbox2_` RAG key.
8. For API type, select **Chat Completions**.
9. VS Code opens **`chatLanguageModels.json`**.
10. If it does not, select the new provider's configuration/gear action in the Language Models editor.
11. Before editing, save a backup of the existing file outside your repository, then reopen the original through the provider's configuration action.
12. Preserve every existing provider.
13. Set the new provider's fields to the values below.
14. If VS Code generated an `apiKey` input/secret reference, **preserve that property unchanged**. The example omits credentials intentionally.

For an otherwise empty file, the provider structure is:

```json
[
  {
    "name": "Appliance DeepSeek",
    "vendor": "customendpoint",
    "apiType": "chat-completions",
    "models": [
      {
        "id": "deepseek-coder-v2:16b-lite-instruct-q4_K_M",
        "name": "DeepSeek - Appliance",
        "url": "https://ollama.rag.local/v1/chat/completions",
        "toolCalling": false,
        "vision": false,
        "maxInputTokens": 3072,
        "maxOutputTokens": 1024
      }
    ]
  }
]
```

15. If section 5 found a different installed DeepSeek name, change `id` to that exact value.
16. For a file containing other providers, add/edit only the **Appliance DeepSeek** object within the existing array, separated from adjacent objects by commas. Do not paste a second top-level array.
17. Confirm the URL is exactly **`https://ollama.rag.local/v1/chat/completions`**.
18. Do not substitute `https://query.rag.local`, `localhost`, an appliance IP-only URL, port `11434`, or port `7443`.
19. Press **Ctrl+S**.
20. Resolve any JSON/schema errors.
21. If the model does not appear immediately, run **Developer: Reload Window** from the Command Palette.

The example uses conservative client input/output budgets totaling 4096 tokens. Use them only when the existing appliance serving context supports that total; ask the administrator to confirm. These fields do not change or limit Ollama's server-side context allocation.

Leave `toolCalling` and `vision` false unless those capabilities have been verified for this exact model and endpoint. Do not enable tools merely to make the model appear in Agent mode.

## 9. Select DeepSeek and send the first message

1. Select **File → Open Folder…**.
2. Open the local project folder you want to work with.
3. If Workspace Trust prompts appear, trust the folder only if its contents are known and trusted.
4. Open the standard VS Code **Chat** view from the **View** menu. Depending on version, it may be under **View → Chat** or **View → Open View… → Chat**.
5. Start a new chat.
6. If a session target is offered, choose **Local**.
7. Set the mode to **Ask**, not Agent.
8. Open the model picker next to/below the chat input.
9. Find the **Appliance DeepSeek** group.
10. Select **DeepSeek - Appliance**.
11. Verify that this model name is displayed before sending your prompt.
12. Do not select **Auto**.
13. Enter **Explain what a Python dictionary is in two short sentences.**
14. Send the message and wait for a response.

A response with this provider selected establishes the basic VS Code-to-ingress connection. Do not treat the model's own claim about its identity as proof; use the configured endpoint, exact installed ID, and section 6's response metadata.

## 10. Ask a coding question

1. Open a source file in the local VS Code workspace.
2. Select a small, nonsecret function.
3. Copy it.
4. Open the appliance DeepSeek **Ask** chat.
5. Type **Explain this function and identify possible bugs:**.
6. Paste the function into the message.
7. Check the appliance model is still selected.
8. Send the message.
9. Review its answer.

The model does not automatically receive every file in your workspace. Supplying a small excerpt works without assuming workspace-search or native tool support.

This establishes chat, not inline autocomplete or automatic multi-file editing. Agent use requires separately verified model/endpoint tool support.

## 11. Reuse the connection

1. Pin **DeepSeek - Appliance** in the model picker if that action is available.
2. Keep other providers available; do not remove them.
3. Check the selected model for each new chat, workspace, or profile. Pinning does not enforce a default.
4. If VS Code asks for utility models, open **Settings** with **Ctrl+,**.
5. Search **`chat.utilityModel`** and select the appliance model through the UI, where supported.
6. Search **`chat.utilitySmallModel`** and select the appliance model through the UI, where supported.
7. Do not guess internal provider/model identifiers in settings JSON.

For later sessions:

1. Connect the PC to the appliance LAN/VPN.
2. Open VS Code.
3. Open Chat in Ask mode.
4. Select the appliance DeepSeek model.
5. Send a short test.

There is **no SSH or port-forward window to keep open**. The existing ingress is the connection.

For LAN-only validation, retain LAN access but disconnect public internet access using your approved procedure, then send another prompt. This verifies this chat's inference route, not the networking behavior of every unrelated installed extension.

## 12. Confirm the document register

DeepSeek chat and the document register are different hostnames on the same appliance.

| Item | Value |
| --- | --- |
| Chat | `https://ollama.rag.local/v1/chat/completions` |
| Documents | `https://query.rag.local/api/documents` |
| Questions over those documents | `https://query.rag.local/api/query` |

`query.rag.local` must resolve to **`192.168.50.186`**. Port **443** is the ingress. Do not use `https://query.rag.local:7443`, `https://ollama.rag.local/api/documents`, or `https://query.rag.local/api/v1/rag/code/documents`.

The register answers only for a signed-in Kuloko user. What comes back is what that user is allowed to see. Documents outside that user's clearance or compartments are omitted. A `gbox2_` developer key is not a credential for this register. On this ingress, `GET /api/v1/rag/code/health` and `GET /api/v1/rag/code/documents` return **404**. The copy of the MCP server under `C:\gbox2\gbox2-mcp` still calls those routes, so do not point VS Code at that copy for documents.

In the same PowerShell window:

```powershell
[System.Net.Dns]::GetHostAddresses('query.rag.local') |
    Select-Object IPAddressToString
Test-NetConnection query.rag.local -Port 443 |
    Select-Object RemoteAddress, RemotePort, TcpTestSucceeded
```

Expected: `192.168.50.186`, port `443`, `TcpTestSucceeded : True`.

Then sign in as the Kuloko user who should see the documents. Use that person's own account. Do not put the password in a file, a chat, or the command line.

```powershell
$Query = 'https://query.rag.local'
$Username = Read-Host 'Kuloko username'
$Secure = Read-Host 'Kuloko password' -MaskInput -AsSecureString
$Password = [System.Net.NetworkCredential]::new('', $Secure).Password
$Web = New-Object Microsoft.PowerShell.Commands.WebRequestSession
$LoginBody = @{ username = $Username; password = $Password } | ConvertTo-Json
$Login = Invoke-RestMethod -Uri "$Query/api/auth/login" -Method Post -ContentType 'application/json' -Body $LoginBody -WebSession $Web -TimeoutSec 30
```

If `$Login.status` is `totp_required`, complete sign-in with the authenticator code. Then clear the password from this process:

```powershell
$Code = Read-Host 'Authenticator code' -MaskInput
$TotpBody = @{ challenge = $Login.challenge; code = $Code } | ConvertTo-Json
Invoke-RestMethod -Uri "$Query/api/auth/totp" -Method Post -ContentType 'application/json' -Body $TotpBody -WebSession $Web -TimeoutSec 30 | Out-Null
Remove-Variable Password, Secure, Code -ErrorAction SilentlyContinue
```

If no authenticator was required:

```powershell
Remove-Variable Password, Secure -ErrorAction SilentlyContinue
```

Confirm the session, then list document names and status only:

```powershell
$Me = Invoke-RestMethod -Uri "$Query/api/auth/me" -WebSession $Web -TimeoutSec 30
$Me.username
$Me.clearance.code
$Me.must_change_password
$Docs = Invoke-RestMethod -Uri "$Query/api/documents?limit=20" -WebSession $Web -TimeoutSec 60
$Docs.total
$Docs.documents | Select-Object name, status, @{Name='classification';Expression={$_.classification.code}}
```

Expected:

- `/api/auth/me` shows that username.
- `must_change_password` is `False`. If it is `True`, change the password in the appliance web UI before continuing. The document list will refuse the session until that is done.
- `/api/documents` returns `total` and the names that account may see.

An empty list means this account currently has no visible documents. It does not mean the register is down. A **401** means the session was not kept; repeat the login with `-WebSession $Web` on every call. A **404** on `/api/v1/rag/code/*` is the removed developer API, not a failure of `/api/documents`.

The document list does not load DeepSeek. A question sent to `/api/query` does use the appliance generation path, which is separate from section 6.

When you are finished with this PowerShell check, drop the session:

```powershell
Invoke-RestMethod -Uri "$Query/api/auth/logout" -Method Post -WebSession $Web -TimeoutSec 30 | Out-Null
```

## 13. Give VS Code the document tools

1. Confirm section 12 listed documents for the account you will use.
2. Confirm Node.js is installed:

```powershell
node --version
(Get-Command node).Source
```

Expected: Node.js 20 or newer, normally `C:\Program Files\nodejs\node.exe`.

3. From the repository, build the MCP server that speaks to the live register:

```powershell
cd C:\sync\kuloko\integrations\gbox2-mcp
npm install
npm run build
Test-Path .\dist\index.js
```

Expected: `True`. This is the server VS Code must run. Leave the older files in `C:\gbox2\gbox2-mcp` in place, and do not select them for this connection.

4. Open the project folder in Windows VS Code, as in section 9.
5. Create or merge `.vscode/mcp.json` in that folder. The repository ignores this file. Preserve any other servers already listed. Do not write the password into the file.

```json
{
  "inputs": [
    {
      "id": "kuloko-username",
      "type": "promptString",
      "description": "Kuloko username"
    },
    {
      "id": "kuloko-password",
      "type": "promptString",
      "description": "Kuloko password",
      "password": true
    },
    {
      "id": "kuloko-totp",
      "type": "promptString",
      "description": "Authenticator code, or leave empty when this account has none",
      "password": true
    }
  ],
  "servers": {
    "gbox2": {
      "type": "stdio",
      "command": "C:/Program Files/nodejs/node.exe",
      "args": ["C:/sync/kuloko/integrations/gbox2-mcp/dist/index.js"],
      "env": {
        "GBOX_BASE_URL": "https://query.rag.local",
        "GBOX_USERNAME": "${input:kuloko-username}",
        "GBOX_PASSWORD": "${input:kuloko-password}",
        "GBOX_TOTP": "${input:kuloko-totp}",
        "NODE_EXTRA_CA_CERTS": "C:/gbox2/tls.crt"
      }
    }
  }
}
```

If `node` is not at that path, use the source printed by `(Get-Command node).Source`, with forward slashes. Keep `GBOX_BASE_URL` as `https://query.rag.local` with no port. Do not set `GBOX_API_KEY`.

6. If Node.js rejects the appliance certificate while the browser accepts it, `C:\gbox2\tls.crt` must be the public certificate already checked in section 4. Restart VS Code after changing it.
7. Press **Ctrl+Shift+P**, run **MCP: List Servers**, select **gbox2**, then **Start**.
8. Approve the trust prompt.
9. Enter the Kuloko username and password when asked. Enter an authenticator code only when the account uses one; otherwise leave that prompt empty.
10. The server status should be **Running**.

The tools are:

| Tool | What it reads |
| --- | --- |
| `gbox2_code_health` | The signed-in username and clearance |
| `gbox2_code_documents` | Allowed document names, status, and classification |
| `gbox2_code_search` | Allowed document names that contain the text you supply |
| `gbox2_code_ask` | A question answered from allowed documents |

`gbox2_code_search` matches names on the register. It does not search inside the files. `gbox2_code_ask` does. Leave its model unset so the appliance uses that user's default. Set a model only to an exact catalog tag that section 5 showed and that this user is allowed to run. Do not send `14b`.

DeepSeek-Coder-V2 on this appliance advertises `completion` and `insert`. It does not advertise tools, so the DeepSeek **Ask** chat from section 9 will not call these tools. Keep `toolCalling` false there. To have a chat call the tools, use **Agent** mode and a model that has already demonstrated a real tool call. When DeepSeek has to explain a document, call the document tool with a tool-capable model, or use the section 12 list, and paste only a short excerpt the same user is allowed to see into the DeepSeek Ask chat.

Verification, in Agent mode with a tool-capable model:

```text
Call only gbox2_code_health and paste the JSON. Then call gbox2_code_documents with limit 5 and paste the document names.
```

A real tool call whose health JSON shows the username from section 12 is the VS Code check. The model's own claim that it looked at the documents is not a check.

## 14. Troubleshooting

| Symptom | Check or action |
| --- | --- |
| Hostname not found or wrong address | Section 2; `ollama.rag.local` must resolve to `192.168.50.186`. |
| Connection refused/timed out | Test port **443**, not 7443 or 11434; check LAN/VPN and firewall access. |
| Certificate authority/trust error | Section 4; use the approved current trust certificate/chain. |
| Certificate name mismatch | Use `ollama.rag.local`, not the IP address; confirm the certificate covers that hostname. |
| Expired certificate | Ask the appliance administrator to repair the existing certificate; do not bypass validation. |
| Browser/PowerShell work, VS Code TLS fails | Follow section 4's optional Node.js trust steps and fully restart VS Code. |
| HTTP 401/403 | Confirm the existing ingress's authentication method and your permission to use it; a RAG key is not an Ollama ingress key. |
| HTTP 404 | Confirm hostname and full `/v1/chat/completions` path; do not send inference to `query.rag.local`. |
| `/api/tags` works but inference gives 502/504 | Ask the administrator to check existing ingress/upstream health and generation timeouts; do not redeploy the stack from this client guide. |
| Model not found | Use the exact installed DeepSeek `name` from section 5. |
| Only Auto appears | Confirm workspace trust, local session, provider visibility, and Ask mode; save provider configuration and reload VS Code. |
| No Custom Endpoint option | Check compatible VS Code/chat components and organization BYOK policy as in section 7. |
| Model unavailable in Agent mode | Use Ask. Do not set `toolCalling: true` without verified support. |
| Slow first reply | Wait for model load; avoid duplicate requests. Ask the administrator about GPU/RAM/concurrent workloads if it persists. |
| Lost context or input-limit errors | Start a fresh chat, provide less code, and confirm the existing runtime context and client budgets with the administrator. |
| Requests use a cloud provider | Explicitly select **DeepSeek - Appliance**, not Auto or another model group. |
| `/api/v1/rag/code/*` returns 404 | Expected on this ingress. Use `https://query.rag.local/api/documents` and the MCP server built in section 13. Do not use the server under `C:\gbox2\gbox2-mcp`. |
| Document list returns 401 | Repeat login and send the same `-WebSession` on `/api/auth/me` and `/api/documents`. In VS Code, restart the gbox2 server and enter the password again. |
| `must_change_password` is true, or document HTTP 403 `password_change_required` | Change the password in the appliance web UI, then sign in again. |
| Authenticator prompt, or login says `totp_required` | Enter the current authenticator code. An empty code cannot finish that login. |
| Document tools never run under DeepSeek | Expected while that model has no tool capability. Use Agent mode with a tool-capable model, or paste a short allowed excerpt into DeepSeek Ask. |
| `gbox2_code_ask` fails while the document list works | The list does not generate text. The question uses the appliance generation path; check section 6 and the account's allowed model. |
| Search finds nothing but documents exist | `gbox2_code_search` matches document names. Use `gbox2_code_ask` to ask about the contents. |

If a corporate proxy intercepts the appliance connection, ask IT to configure the appropriate LAN-host bypass or approved trust chain. Do not disable proxy/TLS security globally.

### Information to give the administrator if help is needed

Provide:

1. The failed step number.
2. The exact error, with any credentials removed.
3. The output of the hostname and TCP checks.
4. Whether the browser `/api/tags` request succeeds.
5. The exact installed DeepSeek model name.
6. Whether the PowerShell inference test succeeds.
7. Your VS Code and chat-component versions.

Do not send passwords, API tokens, private keys, or sensitive source code.

## Completion criteria

The connection is complete when:

1. `ollama.rag.local` resolves to `192.168.50.186`.
2. Windows reaches the existing ingress on port 443 with trusted HTTPS.
3. `/api/tags` lists the existing DeepSeek model.
4. The PowerShell Chat Completions test returns a response for that model.
5. VS Code Ask chat uses **DeepSeek - Appliance** and returns a response.
6. `https://query.rag.local/api/documents`, signed in as the intended user, returns the documents that user is allowed to see.
7. VS Code's gbox2 server is the build from section 13, and `gbox2_code_health` returns that same username.

No appliance rebuild, deployment, model pull, alias creation, or tunnel is part of this procedure.

## References

- [Microsoft: configure VS Code custom model endpoints](https://learn.microsoft.com/en-us/windows-server/ai/configure-visual-studio-code-local-models)
- [VS Code language-model configuration](https://code.visualstudio.com/docs/agent-customization/language-models)
- [VS Code networking and certificate trust](https://code.visualstudio.com/docs/setup/network)
- [VS Code bring-your-own-model chat without sign-in](https://code.visualstudio.com/blogs/2026/06/18/byok-vscode)
- [Ollama OpenAI compatibility](https://docs.ollama.com/api/openai-compatibility)
- [Repository K3s ingress routing](../auto/30-ingress.yaml)
- [Repository GPU/context measurements](gpu-concurrency.md)

Updated 2026-10-26 for the user's existing K3s ingress and the live document register on `query.rag.local`. Windows hostname resolution for `ollama.rag.local` was checked. `GET /api/documents` and `GET /api/auth/me` answer `401` until a Kuloko session is present. `GET /api/v1/rag/code/health` and `GET /api/v1/rag/code/documents` answer `404` on this ingress. The installed model tag, certificate validity, end-to-end inference, and a signed-in document list still need the explicit checks above.
