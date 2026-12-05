# Use a Kuloko API key in VS Code on Windows

Your Kuloko developer key (`gbox2_…`) authenticates the Kuloko MCP tools. It is not a Copilot, OpenAI, or Anthropic API key.

## 1. Prepare the workstation

Install a current version of Visual Studio Code with MCP support and Node.js LTS.

Copy the prebuilt MCP package and the appliance certificate supplied by your administrator to:

```text
C:\gbox2\gbox2-mcp\dist\index.js
C:\gbox2\gbox2-mcp\node_modules\
C:\gbox2\gbox2-mcp\package.json
C:\gbox2\tls.crt
```

On the Ubuntu appliance, `auto/deploy.sh` creates the TLS secret if it is absent and exports the CA certificate to `auto/tls.crt`. Its Windows kit step copies that certificate to `release/vscode/tls.crt`, alongside the MCP build under `release/vscode/gbox2-mcp/`. A legacy self-signed server certificate is replaced; a secret that already has a CA is preserved. Copy the entire package, including its dependencies, rather than just `index.js`. You do not need to build it or run `npm install` on the workstation.

Confirm the installation in PowerShell:

```powershell
node --version
Test-Path 'C:\gbox2\gbox2-mcp\dist\index.js'
Test-Path 'C:\gbox2\gbox2-mcp\node_modules'
Test-Path 'C:\gbox2\tls.crt'
```

All three path checks should return `True`.

Obtain a per-developer API key from your administrator. Do not put the key in source control, screenshots, or chat messages.

## 2. Confirm the appliance address and TLS

Use the appliance URL supplied by your administrator. The existing Windows setup guide uses:

```text
https://query.rag.local:7443
```

Port `7443` is installation-specific. If the appliance uses standard HTTPS, use `https://query.rag.local` instead.

The workstation must resolve `query.rag.local` to the correct appliance or gateway IP. Use your organization's DNS, or ask your administrator for a hosts-file entry:

```text
<appliance-or-gateway-IP> query.rag.local
```

The Windows hosts file is `C:\Windows\System32\drivers\etc\hosts`; editing it requires administrator permissions.

For Node.js, the MCP configuration below explicitly trusts `C:\gbox2\tls.crt` using `NODE_EXTRA_CA_CERTS`. Obtain this certificate through a trusted administrator.

If Windows/browser access also requires trusting the appliance certificate, have IT install it, or run this in an elevated PowerShell session after verifying the certificate:

```powershell
certutil -addstore -f Root C:\gbox2\tls.crt
```

Do not disable TLS verification to work around certificate errors.

## 3. Create the VS Code MCP configuration

Open your project folder in VS Code. Create `.vscode/mcp.json` inside that project:

```json
{
  "inputs": [
    {
      "id": "kuloko-api-key",
      "type": "promptString",
      "description": "Kuloko developer API key",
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
        "GBOX_API_KEY": "${input:kuloko-api-key}",
        "NODE_EXTRA_CA_CERTS": "C:/gbox2/tls.crt"
      }
    }
  }
}
```

Adjust `GBOX_BASE_URL` and the file paths for your installation. If `.vscode/mcp.json` already exists, merge the `gbox2` server and input into it; do not overwrite other servers.

This configuration prompts for your key rather than placing the literal key in the JSON file. Do not replace `${input:kuloko-api-key}` with the key.

## 4. Start the server and verify access

1. Press **Ctrl+Shift+P** and run **MCP: List Servers**.
2. Select **gbox2**, then **Start**.
3. Review and approve the trust prompt if one appears.
4. Enter your Kuloko API key when prompted.
5. Open VS Code Chat in **Agent** mode.
6. Choose an approved tool-capable chat model and enable the gbox2 tools in the tool picker.
7. Ask:

   > Call only gbox2_code_health and show the result.

Confirm that an actual tool call occurs and its response includes `ok: true`; a conversational claim that the connection works is not a connection test.

If the server is not listed after saving the configuration, run **Developer: Reload Window**.

## 5. Use the tools

| Tool | Purpose | Example request |
| --- | --- | --- |
| `gbox2_code_health` | Check API connectivity and authentication | “Call gbox2_code_health.” |
| `gbox2_code_search` | Retrieve matching indexed text chunks without generating an answer | “Use gbox2_code_search to find upload validation with top_k 10.” |
| `gbox2_code_ask` | Run a full RAG query on the appliance | “Use gbox2_code_ask to explain how upload validation works.” |
| `gbox2_code_documents` | List documents and ingestion status | “Use gbox2_code_documents.” |

Despite their historical `code` names, the current tool descriptions refer to the appliance's `rag-docs` retrieval pipeline.

The MCP client sends the key to Kuloko as an `Authorization: Bearer` header. You do not need to add that header manually.

MCP supplies tools, not the chat model that invokes them. VS Code still needs a tool-capable model. For air-gapped or sensitive work, use an approved local/LAN model: choosing a cloud chat model can send tool results to that provider even though the Kuloko tools themselves call the appliance.

## Optional VS Code extension

If your administrator supplies `gbox2-vscode.vsix`, install it through **Extensions → … → Install from VSIX…**.

The extension provides:

- **gbox2: Configure connection**
- **gbox2: Test connection**

The current **Configure connection** implementation stores the key in VS Code SecretStorage but also writes it in plaintext to `.vscode/mcp.json` and can overwrite existing MCP configuration. Prefer the prompted configuration above.

The extension's **Test connection** uses the key stored by its own configuration command; it does not automatically use the prompted key from the manual MCP configuration. Use `gbox2_code_health` to test the manual setup.

## Troubleshooting

| Problem | What to check |
| --- | --- |
| `401 Unauthorized` | The key may be incorrect, expired, or revoked. Obtain a valid key from the administrator. |
| Hostname cannot be resolved | Check DNS or the administrator-supplied hosts-file entry. |
| Connection refused or timed out | Check the appliance address, HTTPS port, LAN/VPN connection, and firewall. |
| Certificate error | Check the hostname and `NODE_EXTRA_CA_CERTS` path; use the correct administrator-supplied certificate and restart the MCP server after changes. |
| `node` or `index.js` not found | Check the executable and script paths in `.vscode/mcp.json`. |
| Missing package/module | Copy the complete prebuilt MCP package, including `node_modules`. |
| Server runs but Chat does not call tools | Select Agent mode, use a tool-capable model, and enable the gbox2 tools. |
| Search returns no matches | Confirm the relevant documents have been indexed and the key is authorized to access them. |

Ask your administrator to revoke the key when it is no longer needed or if it has been exposed.
