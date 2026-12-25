import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MCP, ROOT, ensureBuilt, tmpDir } from './cli-helpers.js';

/** The MCP server (dist/bin/mcp-server.js) over stdio: tool metadata, input validation, behaviour. */

let client: Client;

beforeAll(async () => {
  ensureBuilt();
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  env.CLAWO_API_URL = 'http://127.0.0.1:1';
  client = new Client({ name: 'a2f-test', version: '0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [MCP], env }));
}, 240_000);

afterAll(async () => {
  await client?.close();
});

type ToolResult = { isError?: boolean; content: Array<{ type: string; text?: string }> };

/** The JSON a tool returns: the fields these tests read. */
interface ToolBody {
  ok?: boolean;
  error?: string;
  errors?: string[];
  title?: string;
  print?: Record<string, unknown>;
  audit?: { print: Record<string, unknown> };
  rules?: string[];
  venues?: Array<{ name: string }>;
  kinds?: string[];
  files?: Record<string, string>;
  tikzError?: string;
  language?: string;
  fields?: Array<{ name: string }>;
  $defs?: Record<string, { description?: string }>;
}

async function call(name: string, args: Record<string, unknown>): Promise<{ isError: boolean; body: ToolBody; text: string; raw: ToolResult }> {
  const raw = (await client.callTool({ name, arguments: args })) as ToolResult;
  const text = raw.content[0]?.text ?? '';
  let body: ToolBody = {};
  try {
    body = JSON.parse(text) as ToolBody;
  } catch {
    // validation errors from the SDK are plain text: read `text`
  }
  return { isError: Boolean(raw.isError), body, text, raw };
}

describe('MCP server', () => {
  it('describes every parameter and annotates every tool, with server instructions', async () => {
    expect(client.getInstructions()).toMatch(/figure_schema[\s\S]*figure_patch/);
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining(['figure_schema', 'figure_validate', 'figure_compile', 'figure_audit', 'figure_patch', 'figure_generate', 'figure_status', 'figure_chart', 'figure_export_pptx', 'figure_index_evidence']),
    );
    for (const t of tools) {
      expect(t.annotations, t.name).toBeDefined();
      expect(typeof t.annotations?.readOnlyHint, t.name).toBe('boolean');
      for (const [param, schema] of Object.entries((t.inputSchema.properties ?? {}) as Record<string, { description?: string }>)) {
        expect(schema.description, `${t.name}.${param}`).toBeTruthy();
      }
    }
    expect(tools.find((t) => t.name === 'figure_patch')?.annotations?.destructiveHint).toBe(true);
    expect(tools.find((t) => t.name === 'figure_audit')?.annotations?.readOnlyHint).toBe(true);
  });

  it('rejects out-of-range and unknown values before doing any work', async () => {
    const dir = tmpDir('mcp-gen');
    const r = await call('figure_generate', { caption: 'x', workDir: dir, plannerEngine: 'bogus', targetWidthMm: -5 });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/plannerEngine|targetWidthMm/);
    expect(fs.existsSync(path.join(dir, 'workflow.json'))).toBe(false);
  });

  it('requires absolute paths', async () => {
    const r = await call('figure_compile', { specPath: 'examples/video-world-model.spec.json' });
    expect(r.isError).toBe(true);
    expect(r.body.error).toMatch(/absolute path/);
  });

  it('returns the language reference in parts that fit a tool result', async () => {
    // Characters per part: about 3.5 characters per token, so the guide is about 3-4k tokens and
    // the largest part (the full FigureSpec schema) stays under 20k.
    const budgets: Record<string, number> = { guide: 17_500, spec: 80_000, patch: 24_000, chart: 32_000, 'kind:module': 6_000, 'kind:flow_field': 6_000 };
    for (const [part, budget] of Object.entries(budgets)) {
      const r = await call('figure_schema', part === 'guide' ? {} : { part });
      expect(r.isError, part).toBe(false);
      expect(r.raw.content[0].text!.length, part).toBeLessThanOrEqual(budget);
      expect(r.raw.content[0].text, `${part} is compact`).not.toContain('\n  ');
    }
    const guide = await call('figure_schema', {});
    expect(guide.body.rules!.length).toBeGreaterThan(5);
    expect(guide.body.venues!.map((v) => v.name)).toContain('neurips');
    expect(guide.body.kinds).toContain('flow_field');
    expect(guide.body.language).toMatch(/"flow_field" \{/);
    expect((await call('figure_schema', { part: 'spec' })).body.title).toMatch(/FigureSpec/);
    const patch = await call('figure_schema', { part: 'patch' });
    expect(patch.body.title).toMatch(/FigurePatch/);
    expect(patch.body.$defs?.LayoutNode.description).toMatch(/part "spec"/);
    const kind = await call('figure_schema', { part: 'kind:module' });
    expect(kind.body.fields!.map((f) => f.name)).toContain('emphasis');
    const bad = await call('figure_schema', { part: 'kind:modul' });
    expect(bad.isError).toBe(true);
    expect(bad.body.error).toMatch(/did you mean "module"/);
    expect((await call('figure_schema', { part: 'everything' })).isError).toBe(true);
    expect((await call('figure_schema', { part: 'chart' })).body.title).toBe('Agent2Figure ChartSpec');
  });

  it('validates inline specs', async () => {
    const bad = await call('figure_validate', { spec: { version: '1.0', meta: { claim: 'x' }, root: { id: 'a', kind: 'module' } } });
    expect(bad.isError).toBe(true);
    expect(bad.body.errors!.length).toBeGreaterThan(0);
    const good = await call('figure_validate', { specPath: path.join(ROOT, 'examples/video-world-model.spec.json') });
    expect(good.body.ok).toBe(true);
  });

  it('compiles at the venue width and audits at the same width', async () => {
    const out = tmpDir('mcp-compile');
    const r = await call('figure_compile', { specPath: path.join(ROOT, 'examples/video-world-model.spec.json'), outDir: out, venue: 'nature_1col' });
    expect(r.body.print).toMatchObject({ targetWidthMm: 89, minFontPt: 6 });
    const audit = JSON.parse(fs.readFileSync(path.join(out, 'audit.json'), 'utf-8'));
    for (const issue of audit.issues.filter((i: { code: string }) => i.code === 'small_font')) {
      expect(issue.message).toContain('89mm');
    }
    expect(r.body.audit?.print).toEqual({ widthMm: 89, source: '--venue nature_1col', minFontPt: 6, targetWidthMm: 89 });
    const audited = await call('figure_audit', { svgPath: path.join(out, 'figure.svg') });
    expect(audited.body.print).toEqual({ widthMm: 89, source: 'SVG root width', minFontPt: 6, targetWidthMm: 89 });
  });

  it('writes LaTeX code when asked, and calls a failed export an error', async () => {
    const out = tmpDir('mcp-tikz');
    const specPath = path.join(ROOT, 'examples/video-world-model.spec.json');
    const without = await call('figure_compile', { specPath, outDir: out });
    expect(without.body.files).not.toHaveProperty('tikz');
    const r = await call('figure_compile', { specPath, outDir: out, exportTikz: true });
    expect(r.isError, r.text).toBe(false);
    expect(r.body.files).toMatchObject({ tikz: path.join(out, 'figure.tikz'), tex: path.join(out, 'figure-standalone.tex'), tikzStyle: path.join(out, 'a2f-tikz.sty') });
    expect(fs.readFileSync(r.body.files!.tikz, 'utf-8')).toContain('\\begin{tikzpicture}');

    fs.rmSync(path.join(out, 'figure.tikz'));
    fs.mkdirSync(path.join(out, 'figure.tikz'));
    const failed = await call('figure_compile', { specPath, outDir: out, exportTikz: true });
    expect(failed.isError).toBe(true);
    expect(failed.body.tikzError).toMatch(/figure\.tikz/);
  });

  it('does not overwrite a spec unless asked to', async () => {
    const dir = tmpDir('mcp-patch');
    const spec = path.join(dir, 's.spec.json');
    fs.copyFileSync(path.join(ROOT, 'examples/video-world-model.spec.json'), spec);
    const before = fs.readFileSync(spec, 'utf-8');
    const patch = { ops: [{ op: 'update_meta', patch: { title: 'Patched' } }] };
    const refused = await call('figure_patch', { specPath: spec, patch });
    expect(refused.isError).toBe(true);
    expect(fs.readFileSync(spec, 'utf-8')).toBe(before);

    const out = path.join(dir, 'patched.spec.json');
    const written = await call('figure_patch', { specPath: spec, patch, outPath: out });
    expect(written.isError).toBe(false);
    expect(JSON.parse(fs.readFileSync(out, 'utf-8')).meta.title).toBe('Patched');
    expect(fs.readFileSync(spec, 'utf-8')).toBe(before);

    const inPlace = await call('figure_patch', { specPath: spec, patch, overwrite: true });
    expect(inPlace.isError).toBe(false);
    expect(JSON.parse(fs.readFileSync(spec, 'utf-8')).meta.title).toBe('Patched');
  });
});
