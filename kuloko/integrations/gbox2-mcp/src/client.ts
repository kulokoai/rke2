export interface Gbox2Config {
  baseUrl: string;
  apiKey?: string;
  username?: string;
  password?: string;
  totp?: string;
}

interface CallResult {
  status: number;
  body: unknown;
  session?: string;
}

export class Gbox2Client {
  private sessionCookie: string | null = null;

  constructor(private readonly config: Gbox2Config) {}

  get usesSession(): boolean {
    return Boolean(this.config.username);
  }

  private url(path: string): string {
    return `${this.config.baseUrl.replace(/\/$/, "")}${path}`;
  }

  private async readBody(res: Response): Promise<unknown> {
    const text = await res.text();
    if (!text) return {};
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return { raw: text.slice(0, 500) };
    }
  }

  private sessionFrom(res: Response): string | undefined {
    const cookies =
      typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
    for (const cookie of cookies) {
      const pair = cookie.split(";")[0]?.trim();
      if (pair?.startsWith("kuloko_session=")) return pair;
    }
    return undefined;
  }

  private async call(
    path: string,
    init: RequestInit & { cookie?: string } = {}
  ): Promise<CallResult> {
    const { cookie, ...request } = init;
    const headers = new Headers(request.headers);
    if (cookie) headers.set("Cookie", cookie);
    const res = await fetch(this.url(path), {
      ...request,
      headers,
      cache: "no-store",
      redirect: "manual"
    });
    return {
      status: res.status,
      body: await this.readBody(res),
      session: this.sessionFrom(res)
    };
  }

  private fail(action: string, status: number, body: unknown): never {
    throw new Error(`${action} HTTP ${status}: ${JSON.stringify(body)}`);
  }

  private async ensureSession(force = false): Promise<void> {
    if (!this.usesSession) return;
    if (this.sessionCookie && !force) return;
    const username = this.config.username ?? "";
    const password = this.config.password ?? "";
    if (!username || !password) {
      throw new Error("GBOX_USERNAME and GBOX_PASSWORD are required.");
    }

    const login = await this.call("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password })
    });
    const loginBody = (login.body ?? {}) as { status?: string; challenge?: string };

    if (loginBody.status === "totp_required") {
      if (!this.config.totp) {
        throw new Error(
          "This account requires an authenticator code. Set GBOX_TOTP and start the server again."
        );
      }
      if (!loginBody.challenge) {
        throw new Error("Login asked for an authenticator code but returned no challenge.");
      }
      const totp = await this.call("/api/auth/totp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ challenge: loginBody.challenge, code: this.config.totp })
      });
      if (!totp.session || totp.status >= 400) {
        this.fail("totp", totp.status, totp.body);
      }
      this.sessionCookie = totp.session;
      return;
    }

    if (!login.session || login.status >= 400) {
      this.fail("login", login.status, login.body);
    }
    this.sessionCookie = login.session;
  }

  private async sessionJson(
    path: string,
    init: RequestInit = {},
    action = "request"
  ): Promise<unknown> {
    await this.ensureSession();
    let result = await this.call(path, { ...init, cookie: this.sessionCookie ?? undefined });
    if (result.status === 401) {
      await this.ensureSession(true);
      result = await this.call(path, { ...init, cookie: this.sessionCookie ?? undefined });
    }
    if (result.status >= 400) this.fail(action, result.status, result.body);
    return result.body;
  }

  async health(): Promise<unknown> {
    if (this.usesSession) {
      const me = (await this.sessionJson("/api/auth/me", {}, "health")) as {
        username?: string;
        display_name?: string;
        clearance?: unknown;
        must_change_password?: boolean;
      };
      return {
        ok: me.must_change_password !== true,
        username: me.username,
        display_name: me.display_name,
        clearance: me.clearance,
        must_change_password: me.must_change_password === true
      };
    }

    const res = await fetch(this.url("/api/v1/rag/code/health"), {
      headers: { Authorization: `Bearer ${this.config.apiKey ?? ""}` },
      cache: "no-store"
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`health HTTP ${res.status}: ${JSON.stringify(body)}`);
    return body;
  }

  async search(query: string, topK = 20): Promise<unknown> {
    if (this.usesSession) {
      const params = new URLSearchParams({
        q: query,
        limit: String(Math.max(1, Math.min(topK, 1000)))
      });
      return this.sessionJson(`/api/documents?${params}`, {}, "search");
    }

    const res = await fetch(this.url("/api/v1/rag/code/search"), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.config.apiKey ?? ""}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ query, top_k: topK }),
      cache: "no-store"
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`search HTTP ${res.status}: ${JSON.stringify(body)}`);
    return body;
  }

  async ask(query: string, topK = 30, chatModel?: string): Promise<unknown> {
    if (this.usesSession) {
      const payload: { query: string; top_k: number; chat_model?: string } = {
        query,
        top_k: Math.max(1, Math.min(topK, 200))
      };
      if (chatModel?.trim()) payload.chat_model = chatModel.trim();
      return this.sessionJson(
        "/api/query",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(600_000)
        },
        "query"
      );
    }

    const res = await fetch(this.url("/api/v1/rag/code/query"), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.config.apiKey ?? ""}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        query,
        top_k: topK,
        chat_model: chatModel?.trim() || "14b"
      }),
      cache: "no-store"
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`query HTTP ${res.status}: ${JSON.stringify(body)}`);
    return body;
  }

  async listDocuments(params?: {
    state?: string;
    limit?: number;
    query?: string;
  }): Promise<unknown> {
    if (this.usesSession) {
      const q = new URLSearchParams();
      if (params?.query) q.set("q", params.query);
      if (params?.state) q.set("status", params.state);
      q.set("limit", String(Math.max(1, Math.min(params?.limit ?? 50, 1000))));
      return this.sessionJson(`/api/documents?${q}`, {}, "documents");
    }

    const q = new URLSearchParams();
    if (params?.state) q.set("state", params.state);
    if (params?.limit) q.set("limit", String(params.limit));
    const suffix = q.toString() ? `?${q}` : "";
    const res = await fetch(this.url(`/api/v1/rag/code/documents${suffix}`), {
      headers: { Authorization: `Bearer ${this.config.apiKey ?? ""}` },
      cache: "no-store"
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`documents HTTP ${res.status}: ${JSON.stringify(body)}`);
    return body;
  }
}

export function loadConfigFromEnv(): Gbox2Config {
  const baseUrl = process.env.GBOX_BASE_URL?.trim();
  const apiKey = process.env.GBOX_API_KEY?.trim();
  const username = process.env.GBOX_USERNAME?.trim();
  const password = process.env.GBOX_PASSWORD?.trim();
  const totp = process.env.GBOX_TOTP?.trim();
  if (!baseUrl) {
    throw new Error("GBOX_BASE_URL is required.");
  }
  if (!username && !apiKey) {
    throw new Error("Set GBOX_USERNAME and GBOX_PASSWORD, or GBOX_API_KEY.");
  }
  if (username && !password) {
    throw new Error("GBOX_PASSWORD is required with GBOX_USERNAME.");
  }
  return {
    baseUrl,
    apiKey: apiKey || undefined,
    username: username || undefined,
    password: password || undefined,
    totp: totp || undefined
  };
}
