import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  COMPILER_VERSION,
  FIGURESPEC_GUIDE,
  buildPatcherPrompt,
  compileFigureSpec,
  fieldReferenceMarkdown,
  kindFields,
  nodeKinds,
  parseSourceText,
  undocumentedFields,
} from '../src/index.js';
import { MINIMAL_SPEC_TEXT } from '../src/commands/language.js';

/**
 * The language reference stays in step with the schema: every field has a description, the field
 * tables in docs/figurespec.md are the generated ones, the planner guide names every kind and
 * field, and the examples in the docs compile.
 *
 * Regenerate the docs tables after a schema change with: UPDATE_DOCS=1 npx vitest run tests/spec-docs.test.ts
 */

const ROOT = path.resolve(import.meta.dirname, '..');
const DOC = path.join(ROOT, 'docs/figurespec.md');
const BEGIN = /<!-- BEGIN GENERATED: field reference[^>]*-->\n/;
const END = '<!-- END GENERATED: field reference -->';

describe('FigureSpec reference', () => {
  it('describes every field of every kind, edges, meta, legend, evidence and constraints', () => {
    expect(undocumentedFields()).toEqual([]);
  });

  it('keeps the generated field tables of docs/figurespec.md current', () => {
    const doc = fs.readFileSync(DOC, 'utf-8');
    const m = BEGIN.exec(doc);
    expect(m, 'docs/figurespec.md lost its GENERATED markers').toBeTruthy();
    const start = m!.index + m![0].length;
    const end = doc.indexOf(END, start);
    expect(end).toBeGreaterThanOrEqual(start);
    const expected = `${fieldReferenceMarkdown()}\n`;
    if (process.env.UPDATE_DOCS === '1') {
      fs.writeFileSync(DOC, doc.slice(0, start) + expected + doc.slice(end));
      return;
    }
    expect(doc.slice(start, end), 'run UPDATE_DOCS=1 npx vitest run tests/spec-docs.test.ts').toBe(expected);
  });

  it('names every kind and every kind-specific field in the planner guide', () => {
    for (const kind of nodeKinds()) {
      expect(FIGURESPEC_GUIDE).toContain(`"${kind}"`);
      for (const f of kindFields(kind)!) expect(FIGURESPEC_GUIDE, `${kind}.${f.name}`).toContain(f.name);
    }
    expect(FIGURESPEC_GUIDE).toContain('columns?:integer 1–6');
    expect(FIGURESPEC_GUIDE).toContain('"components"');
    expect(FIGURESPEC_GUIDE).toContain('direction "TB" gives a vertical main axis: a root row (or grid) is transposed');
  });

  it('tells the patcher what replace_node really does and gates on --strict', () => {
    const p = buildPatcherPrompt({
      specPath: 's.json',
      auditJsonPath: 'a.json',
      reviewJsonPath: 'r.json',
      patchPath: 'p.json',
      outDir: 'out',
      cliCmd: 'a2f',
      target: { targetWidthMm: 174, minFontPt: 7 },
    });
    expect(p).toContain('edges to the old id follow the new node');
    expect(p).not.toContain('keeps existing id');
    expect(p).toContain('--strict');
    expect(p).toContain('edge_<index>');
  });

  it('compiles the minimal spec of the docs as written (JSONC)', () => {
    const doc = fs.readFileSync(DOC, 'utf-8');
    const block = /## A minimal spec\n\n```jsonc\n([\s\S]*?)```/.exec(doc)![1];
    expect(block, '`a2f init minimal` writes the spec shown in the docs').toBe(MINIMAL_SPEC_TEXT);
    const parsed = parseSourceText(block);
    expect(parsed.errors).toEqual([]);
    const spec = parsed.value as Record<string, unknown>;
    delete spec.$schema;
    const compiled = compileFigureSpec(spec);
    expect(compiled.ok, compiled.ok ? '' : compiled.validation.errors.join('\n')).toBe(true);
  });

  it('stamps the package version into figures', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8')) as { version: string };
    expect(COMPILER_VERSION).toBe(pkg.version);
  });
});
