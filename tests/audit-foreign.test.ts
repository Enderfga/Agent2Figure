import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { auditSvg } from '../src/audit/svg-audit.js';
import { codes, issuesOf } from './audit-fixtures.js';

const FIX = path.resolve(import.meta.dirname, 'fixtures/audit');
const read = (f: string) => fs.readFileSync(path.join(FIX, f), 'utf-8');

describe('audit: SVGs from other tools', () => {
  it('reads a matplotlib chart: CSS font sizes, <use> marks, legend and the pt page size', () => {
    const r = auditSvg(read('matplotlib-grouped-bars.svg'));
    expect(r.mode).toBe('generic');
    expect(r.print.source).toBe('svg');
    expect(r.print.widthMm).toBeCloseTo(138.12, 1);
    expect(r.counts.texts).toBe(15);
    expect(r.counts.shapes).toBe(15); // five groups of three bars
    // matplotlib writes sizes in pt-sized user units: legend text is 7.3px → 7.3 pt at its own size
    expect(r.metrics.minEffectiveFontPt).toBeCloseTo(7.3, 1);
    expect(r.passedHard).toBe(true);
    expect(codes(r).filter((c) => c.startsWith('legend_'))).toEqual([]);
  });

  it('flags matplotlib text that prints too small once the chart is shrunk', () => {
    const r = auditSvg(read('matplotlib-grouped-bars.svg'), { targetWidthMm: 84 });
    expect(r.print.source).toBe('option');
    expect(codes(r)).toContain('small_font');
  });

  it('reads an Inkscape drawing: mm units, a layer transform, style markers and tspans', () => {
    const svg = read('inkscape-pipeline.svg');
    const r = auditSvg(svg);
    expect(r).toMatchObject({ passedHard: true, mode: 'generic', print: { widthMm: 120, source: 'svg' } });
    expect(r.counts).toMatchObject({ shapes: 2, connectors: 1, texts: 2 });
    expect(r.metrics.minEffectiveFontPt).toBeCloseTo(12, 1);
    expect(r.issues).toEqual([]);

    const short = auditSvg(svg.replace('d="M 45.25,40 H 84.4"', 'd="M 45.25,40 H 80"'));
    expect(issuesOf(short, 'dangling_endpoint').map((i) => i.elementId)).toEqual(['flow']);

    const blocked = auditSvg(
      svg.replace('<path style="fill:#fcede8', '<path style="fill:#e4f4f3;stroke:#2c8c8c;stroke-width:0.5" d="m 55,33 h 20 v 14 h -20 z" id="norm" />\n    <path style="fill:#fcede8'),
    );
    expect(issuesOf(blocked, 'connector_through_shape')[0]).toMatchObject({ elementId: 'flow', relatedIds: ['norm'] });
  });

  it('reads a draw.io export: separate arrowhead paths, switch/foreignObject labels, plated edge labels', () => {
    const svg = read('drawio-pipeline.svg');
    const r = auditSvg(svg);
    expect(r).toMatchObject({ passedHard: true, mode: 'generic' });
    expect(r.counts).toMatchObject({ shapes: 3, connectors: 2, texts: 4 });
    expect(r.issues.filter((i) => i.severity === 'hard')).toEqual([]);

    const unplated = auditSvg(svg.replace('<rect fill="#ffffff" stroke="none" x="183" y="52" width="34" height="14"/>', ''));
    expect(codes(unplated)).toContain('connector_through_text');

    const short = auditSvg(
      svg.replace('<path d="M 120 60 L 273.63 60"', '<path d="M 120 60 L 253.63 60"').replace('<path d="M 278.88 60 L 271.88 63.5 L 273.63 60 L 271.88 56.5 Z"', '<path d="M 258.88 60 L 251.88 63.5 L 253.63 60 L 251.88 56.5 Z"'),
    );
    expect(codes(short)).toContain('dangling_endpoint');
  });

  it('reads the series of a matplotlib line chart as data, not as connectors', () => {
    const r = auditSvg(read('matplotlib-line-markers.svg'));
    expect(r.mode).toBe('generic');
    expect(r.counts.connectors).toBe(0);
    expect(r.passedHard).toBe(true);
    expect(codes(r).filter((c) => c.startsWith('connector_') || c === 'dangling_endpoint' || c === 'non_orthogonal_connector')).toEqual([]);
  });

  it('tells a two-point series from a double-headed arrow by whether its end marks are the same shape', () => {
    const square = (x: number, y: number) => `<path d="M ${x - 2} ${y - 2} h 4 v 4 h -4 Z" fill="#3b7ec2"/>`;
    const series = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 120" width="300" height="120">
      <path d="M 40 90 L 260 30" fill="none" stroke="#3b7ec2" stroke-width="1.5"/>${square(40, 90)}${square(260, 30)}</svg>`;
    expect(auditSvg(series).counts.connectors).toBe(0);
    // Heads centred on the ends, pointing away from each other: a connector.
    const arrow = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 120" width="300" height="120">
      <rect x="10" y="40" width="20" height="40" fill="#eee" stroke="#333"/><rect x="270" y="40" width="20" height="40" fill="#eee" stroke="#333"/>
      <path d="M 34 60 L 266 60" fill="none" stroke="#333"/>
      <path d="M 30 60 L 38 56 L 38 64 Z" fill="#333"/><path d="M 270 60 L 262 56 L 262 64 Z" fill="#333"/></svg>`;
    expect(auditSvg(arrow).counts.connectors).toBe(1);
  });

  it('sees overlapping boxes drawn with <path>', () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 120" width="300" height="120">
      <path d="M10 10 H130 V70 H10 Z" fill="#dae8fc" stroke="#6c8ebf"/>
      <path d="M100 30 H220 V90 H100 Z" fill="#f8cecc" stroke="#b85450"/></svg>`;
    const r = auditSvg(svg);
    expect(r.counts.shapes).toBe(2);
    expect(codes(r, 'hard')).toEqual(['shape_overlap']);
  });

  it('resolves translated groups, so an arrow that touches both boxes is attached', () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 100" width="400" height="100">
      <defs><marker id="m" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0 L10 5 L0 10 Z"/></marker></defs>
      <g transform="translate(10,10)"><rect width="120" height="60" fill="#eee" stroke="#333"/></g>
      <g transform="translate(250,10)"><rect width="120" height="60" fill="#eee" stroke="#333"/></g>
      <line x1="130.5" y1="40" x2="249.5" y2="40" stroke="#333" stroke-width="1" marker-end="url(#m)"/></svg>`;
    const r = auditSvg(svg);
    expect(r.counts).toMatchObject({ shapes: 2, connectors: 1 });
    expect(codes(r, 'hard')).toEqual([]);
  });

  it('reports a foreign diagonal connector as soft, not as a contract violation', () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200" width="400" height="200">
      <defs><marker id="m" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0 L10 5 L0 10 Z"/></marker></defs>
      <rect x="10" y="10" width="100" height="50" fill="#eee" stroke="#333"/><rect x="280" y="130" width="100" height="50" fill="#eee" stroke="#333"/>
      <path d="M 110.5 60.5 L 279.6 129.6" fill="none" stroke="#333" marker-end="url(#m)"/></svg>`;
    const [i] = issuesOf(auditSvg(svg), 'non_orthogonal_connector');
    expect(i.severity).toBe('soft');
  });
});
