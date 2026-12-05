# VS Code + appliance Qwen Coder

These steps run on a **separate Windows PC** — the machine that will chat with the appliance. They are not performed on the Windows workstation that holds this repository. The target PC needs no clone of Kuloko.

Continue, in a normal Windows VS Code window, is the chat. The model runs on the appliance. Kuloko document search stays in the browser at `https://query.rag.local`; paste the excerpts you need into Continue.

VS Code's regular Chat window (the title-bar **Chat** icon, or **Ctrl+Alt+I**) is a different panel. Its bottom row is **+**, **Agent**, and **Auto** or **Copilot**. That window does not use the Continue model. A prompt there returns **Language model unavailable**, and highlighting a model name there does not select it. Use **Continue: Focus Continue Chat**.

## Values

| Purpose | Value |
| --- | --- |
| Appliance | `192.168.50.186` |
| Ollama base URL (`apiBase`) | `https://ollama.rag.local` |
| Installed models | `https://ollama.rag.local/api/tags` |
| Kuloko UI | `https://query.rag.local` |
| Model tag | `qwen2.5-coder:14b-instruct-q5_K_M` |
| Context / output | 4096 / 1024 tokens |
| Continue config | `%USERPROFILE%\.continue\config.yaml` |
| Inference key file | `%USERPROFILE%\.continue\.env` |
| Trust certificate | `C:\gbox2\tls.crt` |

HTTPS is port **443**. Continue's Ollama provider appends `/api/chat`. `apiBase` is the site root: no `/v1`, no `/chat/completions`.

`https://ollama.rag.local` requires an inference key on `Authorization: Bearer`. A request with no header, or with the wrong key, is **401**. The appliance's own ingest and query path uses in-cluster `http://ollama:11434` and does not send this key.

The inference key is Kubernetes secret `ollama-edge`, key `api-key`. An administrator retrieves it on the appliance and gives it to the operator once, outside this file:

```bash
kubectl -n rag get secret ollama-edge -o jsonpath='{.data.api-key}' | base64 -d ; echo
```

That secret is created by `auto/deploy.sh`. It is not the document-tools key. The document-tools key is the `gbox2_` value in secret `developer-api`, and it is sent only to `https://query.rag.local/api/v1/rag/code/*`. Put neither value in `config.yaml`, and do not paste either into a chat.

Leave Continue's OpenAI, Anthropic, and Gemini boxes empty.

The keyed host is `auto/30b-ollama-edge-auth.yaml`, applied by `auto/deploy.sh`. Current Compose does not publish `ollama.rag.local`. If a request with no key returns **200**, that appliance has not been updated yet. Stop, and have the administrator deploy before continuing. A **404** means this host is not published on that appliance.

## 1. Reach the appliance

On the target PC, join the appliance LAN or VPN.

If a name does not resolve, edit `C:\Windows\System32\drivers\etc\hosts` in Notepad **Run as administrator** (filter **All Files**). One line:

```text
192.168.50.186  ollama.rag.local query.rag.local
```

Save as `hosts`, then run `ipconfig /flushdns`.

If the browser reports an untrusted certificate, save the verified public PEM as `C:\gbox2\tls.crt` and inspect it:

```powershell
Test-Path 'C:\gbox2\tls.crt'
certutil -dump 'C:\gbox2\tls.crt'
```

Expect `True`. Match the fingerprint, dates, and chain with the administrator. For the appliance's self-signed certificate, the Subject Alternative Name includes `ollama.rag.local` and `query.rag.local`. Import it for the current user:

```powershell
certutil -user -addstore Root 'C:\gbox2\tls.crt'
```

Accept the Windows trust prompt and restart the browser. For a CA-issued certificate, IT installs the root and intermediates. Keep TLS verification enabled. The browser does not send the API key, so the address bar only checks the certificate.

Open `https://query.rag.local` and sign in.

## 2. Store the inference key

On the target PC, create the folder `%USERPROFILE%\.continue` if it is missing. Create this file. The name is `.env`, not `.env.txt`.

`%USERPROFILE%\.continue\.env`

```text
OLLAMA_EDGE_API_KEY=
```

Paste the inference key after the `=`. No quotes. Save. Do not commit this file or copy it into a project. Continue reads this file. A Windows user environment variable and a PowerShell `$env:` value do not reach Continue inside VS Code.

## 3. Confirm the lock and the model

In PowerShell on the target PC, load the key into that window only. Do not print it.

```powershell
$env:OLLAMA_EDGE_API_KEY = (Get-Content "$env:USERPROFILE\.continue\.env" | Where-Object { $_ -like 'OLLAMA_EDGE_API_KEY=*' }).Substring(20)
curl.exe -sS -o NUL -w "no-key:%{http_code}`n" https://ollama.rag.local/api/tags
curl.exe -sS -o "$env:TEMP\ollama-tags.json" -w "with-key:%{http_code}`n" -H "Authorization: Bearer $env:OLLAMA_EDGE_API_KEY" https://ollama.rag.local/api/tags
Remove-Item Env:OLLAMA_EDGE_API_KEY
```

`no-key` must be `401`. `with-key` must be `200`. If `no-key` is `200`, the appliance is still open. Stop and wait for the deploy. If `with-key` is `401`, the key in `.env` is wrong.

Open `%TEMP%\ollama-tags.json`. Copy the Qwen coder entry's `name`, including the tag. On the current appliance that name is `qwen2.5-coder:14b-instruct-q5_K_M`. Other installed models stay out of the Continue config. The `context_length` on that entry is the model's maximum. Continue requests 4096. Delete `%TEMP%\ollama-tags.json` after copying the name.

## 4. Install Continue

1. Install VS Code from https://code.visualstudio.com/Download if needed.
2. Open a local window, not WSL, Remote-SSH, or a Dev Container.
3. **Ctrl+Shift+X**, search `@id:Continue.continue`, install **Continue** (`Continue.continue`). Listing: https://marketplace.visualstudio.com/items?itemName=Continue.continue.
4. Reload if asked. Under `@installed`, Continue is present and enabled.
5. Skip Hub, GitHub, and model-provider sign-in. Section 6 is the configuration.

If the target PC cannot reach the Marketplace, download the stable VS Code `.vsix` that matches the editor version and Windows architecture from https://github.com/continuedev/continue/releases (Assets). Skip source archives, the CLI, and JetBrains builds. Run **Extensions: Install from VSIX…**, install any required dependency packages the same way, and reload. `connect/gbox2-vscode.vsix` in this repository is a different extension.

## 5. Trust the project folder

1. **File → Open Folder…** and open the operator's own project on the target PC. That folder is their code, not a copy of this repository.
2. When VS Code asks whether to trust the authors of that folder, choose **Yes, I trust the authors**. Continue stays disabled until the folder is trusted.
3. If the prompt was dismissed, the status bar shows **Restricted Mode** and the Continue extension page says **This extension has been disabled because the current workspace is not trusted.** Click **Restricted Mode**, or run **Workspaces: Manage Workspace Trust**, and trust that project folder. Reload if asked. Trust only a folder whose contents are known.

## 6. Write the Continue config

Create this file on the target PC. The filename is `config.yaml`, not `config.yaml.txt`. Back up an existing file outside the project first. Every VS Code profile for this Windows user shares this file.

`%USERPROFILE%\.continue\config.yaml`

```yaml
name: Appliance Qwen Coder Only
version: 1.0.0
schema: v1

models:
  - name: Qwen Coder - Appliance
    provider: ollama
    model: qwen2.5-coder:14b-instruct-q5_K_M
    apiBase: https://ollama.rag.local
    roles:
      - chat
    capabilities: []
    defaultCompletionOptions:
      contextLength: 4096
      maxTokens: 1024
      temperature: 0.1
    requestOptions:
      verifySsl: true
      caBundlePath: C:/gbox2/tls.crt
      headers:
        Authorization: Bearer ${{ secrets.OLLAMA_EDGE_API_KEY }}

context: []
docs: []
mcpServers: []
data: []
```

1. Set `model` to the exact `name` copied from `/api/tags`.
2. Leave `apiBase` as `https://ollama.rag.local`.
3. `caBundlePath` is the PEM from section 1. Remove that line only when the target PC already trusts the chain. Leave `verifySsl: true`.
4. Keep the `Authorization` header line. It reads the key from `%USERPROFILE%\.continue\.env`. Do not replace `${{ secrets.OLLAMA_EDGE_API_KEY }}` with the key itself.
5. Keep the single `chat` role, empty `capabilities`, and `contextLength: 4096`.
6. Save, and fix any YAML errors.

There is no `apiKey` line. The OpenAI, Anthropic, and Gemini boxes stay empty.

A PC that was already configured without the header needs both edits: the header block above, and the `.env` file from section 2. Restart VS Code after saving them. Until the appliance deploy, the header is ignored and chat still works. After the deploy, chat without the header returns **401**.

## 7. Editor settings

Press **Ctrl+Shift+P**, type `Open User Settings (JSON)`, and run **Preferences: Open User Settings (JSON)**. The file is `%APPDATA%\Code\User\settings.json`. Use the **User** file, not **Preferences: Open Workspace Settings (JSON)**.

The other way there is **File → Preferences → Settings** (**Ctrl+,**), then the **Open Settings (JSON)** icon at the top right of the Settings tab.

The file is one `{ ... }` object. Add these keys inside the braces. Leave every existing line in place. If a key is already present, change its value. Put a comma between entries. Save with **Ctrl+S**.

```json
"telemetry.telemetryLevel": "off",
"continue.enableTabAutocomplete": false,
"continue.enableNextEdit": false,
"continue.pauseCodebaseIndexOnStart": true
```

A file that already has settings looks like this after the merge:

```json
{
  "editor.fontSize": 14,
  "workbench.colorTheme": "Default Dark Modern",
  "telemetry.telemetryLevel": "off",
  "continue.enableTabAutocomplete": false,
  "continue.enableNextEdit": false,
  "continue.pauseCodebaseIndexOnStart": true
}
```

For a PC that must also skip editor update checks, merge these as well:

```json
"update.mode": "none",
"extensions.autoCheckUpdates": false,
"extensions.autoUpdate": false
```

Quit every VS Code window and open VS Code again.

## 8. Select the model

1. Press **Ctrl+Shift+P** and run **Continue: Focus Continue Chat**, or click the Continue icon on the left.
2. Open the config dropdown above the chat input. Select **Appliance Qwen Coder Only**.
3. Select **Qwen Coder - Appliance**. It shows at the top of the Continue panel.
4. A card may still ask for **OpenAI**, **Anthropic**, and **Gemini** keys. That card is not where this model is chosen. Click its **X**. Leave the fields empty. Do not click **Connect**. Connect writes cloud models into `config.yaml`. The **X** appears after **Qwen Coder - Appliance** is selected.
5. The **Local** tab on that card installs Ollama on the target PC. Skip it. The model already runs on the appliance.
6. Set Continue's mode to **Chat**.

The input in this panel has no **Auto** and no **Copilot** control. If those labels are on the text box, that box is the regular Chat window. Close it and return to Continue.

If **Connect** was already used, delete every model in `config.yaml` except **Qwen Coder - Appliance**, save, and restart VS Code. Keep the `Authorization` header on that model. The active model list remains this one model.

## 9. Send a test prompt

In the Continue panel, mode **Chat**, model **Qwen Coder - Appliance**, send:

```text
Write a small Python function that adds two numbers.
```

The first load can take several minutes. Send it once. A reply that contains a Python function is the pass.

Have the administrator confirm the request in the Ollama logs and that the loaded model is `qwen2.5-coder:14b-instruct-q5_K_M`. The model's description of itself is not that check.

If Continue itself shows an error, open **View → Output**, choose **Continue**, and read the last lines. When section 3's keyed `curl.exe` returns `200` and Continue does not, check `%USERPROFILE%\.continue\.env` and the header line in `config.yaml`, then `caBundlePath`. `C:\gbox2\tls.crt` must be the same public PEM the browser trusts. Restart VS Code after any change to `.env` or `config.yaml`.

Paste a small non-secret function into the same chat and ask for an explanation. Apply edits yourself.

To show chat still works with public internet blocked, keep the appliance LAN or VPN up, block other egress from that PC, restart VS Code, and repeat the prompt. Restore normal access afterward. Agent mode and tool calling stay unused.

## 10. Use Kuloko documents

Continue does not query the index. Signed-in retrieval in Kuloko applies clearance and compartments. Text pasted into Ollama is not checked again.

1. At `https://query.rag.local`, sign in and confirm the documents you need are visible.
2. Ask, for example: `Find the indexed files describing our upload-validation API. Return the relevant requirements and short code excerpts, with source citations. Do not write the implementation yet.`
3. Copy the excerpts and citations you will use.
4. In **Continue → Qwen Coder - Appliance → Chat**, send:

```text
Generate [the function or feature] for my local project.

Reference material retrieved from our appliance:
[paste the relevant excerpts and source citations]

Current code:
[paste the small local function/file excerpt]

Follow the cited interfaces and coding rules.
Ask if a required detail is missing; do not invent it.
Return the proposed code and tests, and identify the sources used.
```

5. Review the result, apply it by hand, and run the project's tests.

Paste the excerpts again when you start a new chat.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| "This extension has been disabled because the current workspace is not trusted." | Section 5. **Workspaces: Manage Workspace Trust**, trust the project folder, and reload. |
| "Language model unavailable", or a model name highlights and Enter does nothing | That is the regular Chat window (**Ctrl+Alt+I**, bottom row **+** / **Agent** / **Auto**). Close it. Section 8: **Continue: Focus Continue Chat**, mode **Chat**, model **Qwen Coder - Appliance**. |
| Continue still asks for OpenAI, Anthropic, or Gemini keys | The first-run card is still open. Click its **X**. Leave the keys empty. Do not click **Connect**, and do not use the card's **Local** tab. |
| Model missing after restart | `%USERPROFILE%\.continue\config.yaml` exists (not `.txt`), YAML is valid, **Appliance Qwen Coder Only** is selected, and `model` matches `/api/tags`. |
| Requests go to localhost | `apiBase` is `https://ollama.rag.local`. The model runs on the appliance. |
| `401` from `/api/tags` or from Continue | Section 3. `.env` has `OLLAMA_EDGE_API_KEY`, and `config.yaml` sends `Authorization: Bearer ${{ secrets.OLLAMA_EDGE_API_KEY }}`. Restart VS Code after editing `.env`. The `gbox2_` document key is a different secret. |
| No-key `/api/tags` returns `200` | The appliance deploy that adds the key check has not been applied. |
| `404` | This host is not published, or `apiBase` includes `/v1`. |
| Browser trusts the cert, Continue does not | `requestOptions.caBundlePath` is the approved PEM. Restart VS Code. |
| Context or memory error | Shorter input. The administrator confirms the 4096 context and GPU residency. |
| Answer ignores project documents | Section 10. Retrieval is the Kuloko UI, then a paste. |
| A cloud model appears in the request | Stop. Recheck **Appliance Qwen Coder Only** and delete every other model from `config.yaml`. |

A key that was pasted into an earlier copy of this guide has to be revoked by the administrator. Removing the text does not revoke it.

## Done

Record the date, target PC, Windows user, VS Code version, Continue version and install method (Marketplace, or VSIX SHA-256), appliance IP, Qwen coder tag, and the trust-certificate fingerprint and expiry. Keep prompts, document text, passwords, and keys out of the record.

- [ ] `/api/tags` with no key returns `401`, and the same request with the inference key returns `200` and `qwen2.5-coder:14b-instruct-q5_K_M`.
- [ ] `%USERPROFILE%\.continue\.env` holds `OLLAMA_EDGE_API_KEY`, and `config.yaml` references it with `${{ secrets.OLLAMA_EDGE_API_KEY }}`. The key text is not in `config.yaml`.
- [ ] `%USERPROFILE%\.continue\config.yaml` has that one Ollama model, `chat` only, `verifySsl: true`, and context 4096.
- [ ] The test prompt returns a Python function from the Continue panel, and the appliance logs show that request on the installed model.
- [ ] The same prompt still works after VS Code is fully quit and reopened.
- [ ] Kuloko login works, and a short excerpt pasted into Continue produces the requested suggestion.

**PASS** when those boxes are checked. A cloud model request, a TLS bypass, a no-key `200` from `/api/tags`, or a failed keyed `/api/tags` check is **FAIL**.

## References

Checked against the publisher docs on **2026-10-27**:

- [Continue without internet](https://docs.continue.dev/guides/running-continue-without-internet)
- [Continue local configuration](https://docs.continue.dev/guides/understanding-configs)
- [Continue Ollama provider](https://docs.continue.dev/customize/model-providers/top-level/ollama)
- [Continue YAML reference](https://docs.continue.dev/reference)
- [Continue secrets](https://docs.continue.dev/faqs)
- [Install from a VSIX](https://code.visualstudio.com/docs/configure/extensions/extension-marketplace#install-from-a-vsix)
