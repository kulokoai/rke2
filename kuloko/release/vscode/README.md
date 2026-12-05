# VS Code artifacts (built on the Ubuntu server)

Generated files in this folder are **not in git** (see `.gitignore`). The complete Windows kit is created on the **Ubuntu appliance** by **`auto/deploy.sh`** step `[2h/8]` — not on Windows, not by `git pull`.

After a successful build you should have:

- `gbox2-mcp/dist/index.js` — MCP server for VS Code
- `gbox2-vscode.vsix` — optional extension installer
- `tls.crt` — appliance CA public certificate (`CA:TRUE`). Import this into Windows Trusted Root. The server certificate stays in `rag/rag-tls`.
- `windows-trust-rag-tls.ps1` — Windows certificate diagnostic/trust helper
- `SETUP-NOTES.txt` — hosts entry and service URL

Copy this folder's contents to `C:\gbox2\`. See `vscxo.md` at the repo root.

Set `GBOX_WINDOWS_HOST_IP` to the Windows-facing router/LAN IP when deploying; otherwise the appliance's first IP is used. Verify the generated hosts entry and TCP 7443 → appliance TCP 443 routing.

Deployment creates a private CA and the `rag/rag-tls` secret on first run if that secret is absent, and replaces a server certificate that has no CA in the secret. It exports the CA certificate to `auto/tls.crt`. Secrets that already contain a CA are not replaced. Invalid, expired, not-yet-valid, or wrong-host certificates stop deployment before artifact builds. Generated private keys are deleted with the temp directory and are never packaged. `SKIP_VSCODE_ARTIFACTS=1` skips kit builds/packaging, but still provisions TLS and exports `auto/tls.crt`.

`scripts/build-vscode-artifacts.sh` builds only the MCP and VSIX artifacts; use deployment for a complete kit.
