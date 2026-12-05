import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";

const SECRET_KEY = "gbox2.apiKey";

function mcpServerPath(context: vscode.ExtensionContext): string {
  const configured = vscode.workspace.getConfiguration("gbox2").get<string>("mcpServerPath")?.trim();
  const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;

  const candidates = [
    configured,
    path.join(context.extensionPath, "mcp", "dist", "index.js"),
    workspaceRoot ? path.join(workspaceRoot, "release", "vscode", "gbox2-mcp", "dist", "index.js") : "",
    workspaceRoot ? path.join(workspaceRoot, "integrations", "gbox2-mcp", "dist", "index.js") : "",
    path.join(context.extensionPath, "..", "gbox2-mcp", "dist", "index.js"),
    path.join(context.extensionPath, "..", "..", "integrations", "gbox2-mcp", "dist", "index.js")
  ].filter((p): p is string => Boolean(p?.trim()));

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }

  throw new Error(
    [
      "gbox2 MCP server not found.",
      "Copy release/vscode/gbox2-mcp from the Ubuntu server to this PC, or build:",
      "  cd integrations/gbox2-mcp && npm install && npm run build",
      "Then set gbox2.mcpServerPath to dist/index.js, or reinstall a VSIX built by deploy.sh.",
      `Checked: ${candidates.join("; ")}`
    ].join(" ")
  );
}

async function writeMcpConfig(context: vscode.ExtensionContext, baseUrl: string, apiKey: string) {
  const serverJs = mcpServerPath(context);
  const mcpEntry = {
    servers: {
      gbox2: {
        type: "stdio",
        command: "node",
        args: [serverJs],
        env: {
          GBOX_BASE_URL: baseUrl.replace(/\/$/, ""),
          GBOX_API_KEY: apiKey
        }
      }
    }
  };

  const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
  if (!workspaceFolder) {
  void vscode.window.showWarningMessage(
      "Open a workspace folder to write .vscode/mcp.json, or add the server manually (see vscxo.md)."
    );
    return;
  }

  const vscodeDir = path.join(workspaceFolder.uri.fsPath, ".vscode");
  await fs.promises.mkdir(vscodeDir, { recursive: true });
  const target = path.join(vscodeDir, "mcp.json");
  await fs.promises.writeFile(target, `${JSON.stringify(mcpEntry, null, 2)}\n`, "utf8");
  void vscode.window.showInformationMessage(`Wrote ${target}. Reload VS Code to enable the gbox2 MCP server.`);
}

export function activate(context: vscode.ExtensionContext) {
  context.subscriptions.push(
    vscode.commands.registerCommand("gbox2.configure", async () => {
      const baseUrl =
        (await vscode.window.showInputBox({
          title: "gbox2 base URL",
          value: vscode.workspace.getConfiguration("gbox2").get<string>("baseUrl") ?? "https://query.rag.local",
          prompt: "Example: https://query.rag.local"
        })) ?? "";

      if (!baseUrl.trim()) return;

      const apiKey = await vscode.window.showInputBox({
        title: "gbox2 API key",
        password: true,
        prompt: "Paste the gbox2_… key from deploy output or kubectl secret developer-api"
      });
      if (!apiKey?.trim()) return;

      await context.secrets.store(SECRET_KEY, apiKey.trim());
      await vscode.workspace.getConfiguration("gbox2").update("baseUrl", baseUrl.trim(), true);
      await writeMcpConfig(context, baseUrl.trim(), apiKey.trim());
    }),

    vscode.commands.registerCommand("gbox2.testConnection", async () => {
      const baseUrl = vscode.workspace.getConfiguration("gbox2").get<string>("baseUrl") ?? "https://query.rag.local";
      const apiKey = await context.secrets.get(SECRET_KEY);
      if (!apiKey) {
        void vscode.window.showErrorMessage("Run gbox2: Configure connection first.");
        return;
      }
      try {
        const res = await fetch(`${baseUrl.replace(/\/$/, "")}/api/v1/rag/code/health`, {
          headers: { Authorization: `Bearer ${apiKey}` }
        });
        const body = await res.json();
        if (!res.ok) {
          void vscode.window.showErrorMessage(`gbox2 health failed: ${JSON.stringify(body)}`);
          return;
        }
        void vscode.window.showInformationMessage(
          `gbox2 OK — rag-docs / Qwen pipeline reachable (${(body as { key?: { prefix?: string } }).key?.prefix ?? "key"})`
        );
      } catch (error) {
        void vscode.window.showErrorMessage(
          error instanceof Error ? error.message : "Connection failed (TLS/DNS/firewall?)"
        );
      }
    }),

    vscode.commands.registerCommand("gbox2.openDocs", () => {
      const docPath = path.join(context.extensionPath, "..", "..", "vscxo.md");
      if (fs.existsSync(docPath)) {
        void vscode.commands.executeCommand("vscode.open", vscode.Uri.file(docPath));
      } else {
        void vscode.window.showInformationMessage("See vscxo.md in the gbox2 repository root.");
      }
    })
  );
}

export function deactivate() {}
