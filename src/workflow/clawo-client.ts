import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';

export interface ClawoClientOptions {
  baseUrl?: string;
  token?: string;
}

function defaultBaseUrl(): string {
  return process.env.CLAWO_API_URL || process.env.CLAUDE_CODE_API_URL || 'http://127.0.0.1:18796';
}

function defaultAuthToken(): string | null {
  const envToken = process.env.CLAWO_AUTH_TOKEN || process.env.OPENCLAW_SERVER_TOKEN;
  if (envToken && envToken !== 'disabled') return envToken;
  try {
    const filePath = path.join(os.homedir(), '.openclaw', 'server-token');
    const tok = fs.readFileSync(filePath, 'utf-8').trim();
    return tok || null;
  } catch {
    return null;
  }
}

function httpRequest(
  url: string,
  method: string,
  headers: Record<string, string>,
  body?: string,
): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(
      u,
      {
        method,
        headers: body === undefined ? headers : { ...headers, 'Content-Length': String(Buffer.byteLength(body)) },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

export class ClawoClient {
  readonly baseUrl: string;
  readonly token: string | null;

  constructor(opts?: ClawoClientOptions) {
    this.baseUrl = (opts?.baseUrl ?? defaultBaseUrl()).replace(/\/+$/, '');
    this.token = opts?.token ?? defaultAuthToken();
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.token) h.Authorization = `Bearer ${this.token}`;
    return h;
  }

  async health(): Promise<{ ok: boolean; version?: string; error?: string }> {
    try {
      const resp = await httpRequest(`${this.baseUrl}/health`, 'GET', this.headers());
      const parsed = JSON.parse(resp.text) as { ok?: boolean; version?: string };
      return { ok: Boolean(parsed.ok), version: parsed.version };
    } catch (err) {
      return { ok: false, error: `Cannot reach Claw Orchestrator at ${this.baseUrl}: ${(err as Error).message}` };
    }
  }

  async callTool<T = Record<string, unknown>>(name: string, params: Record<string, unknown> = {}): Promise<T> {
    const resp = await httpRequest(
      `${this.baseUrl}/tool/${encodeURIComponent(name)}`,
      'POST',
      this.headers(),
      JSON.stringify(params),
    );
    let parsed: { ok?: boolean; result?: T; error?: string };
    try {
      parsed = JSON.parse(resp.text) as { ok?: boolean; result?: T; error?: string };
    } catch {
      throw new Error(`clawo /tool/${name} returned HTTP ${resp.status}: ${resp.text.slice(0, 200)}`);
    }
    if (resp.status >= 400 || parsed.ok === false) {
      throw new Error(`clawo /tool/${name} failed: ${parsed.error ?? resp.text.slice(0, 300)}`);
    }
    return (parsed.result ?? parsed) as T;
  }

  async startWorkflow(params: { spec: Record<string, unknown> }): Promise<{ runId: string; [k: string]: unknown }> {
    return this.callTool('workflow_start', params);
  }

  async getWorkflowStatus(runId: string): Promise<Record<string, unknown>> {
    return this.callTool('workflow_status', { runId });
  }

  async waitForWorkflow(
    runId: string,
    opts?: {
      pollMs?: number;
      timeoutMs?: number;
      onUpdate?: (status: Record<string, unknown>) => void;
    },
  ): Promise<Record<string, unknown>> {
    const pollMs = opts?.pollMs ?? 3000;
    const timeoutMs = opts?.timeoutMs ?? 20 * 60 * 1000;
    const deadline = Date.now() + timeoutMs;
    const terminal = new Set(['completed', 'failed', 'cancelled', 'awaiting_human']);

    while (Date.now() < deadline) {
      const st = await this.getWorkflowStatus(runId);
      opts?.onUpdate?.(st);
      const state = String(st.state ?? st.status ?? '');
      if (terminal.has(state)) {
        return st;
      }
      await new Promise((r) => setTimeout(r, pollMs));
    }
    throw new Error(`Timed out waiting for clawo workflow ${runId} after ${timeoutMs}ms`);
  }
}
