import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  compileFigureSpec,
  expandFigureSpec,
  isContainerNode,
  type ContainerNode,
  type LayoutNode,
  loadSpecFile,
  parseSourceText,
  validateFigureSpec,
} from '../src/index.js';
import { extractEmbeddedSpec } from '../src/commands/language.js';

function ids(n: LayoutNode): string[] {
  return [n.id, ...(isContainerNode(n) ? n.children.flatMap(ids) : [])];
}

const COMPONENT_SPEC = {
  meta: { claim: 'Two sublayers built from one component.' },
  styles: {
    frozenEncoder: { role: 'frozen', icon: 'frozen' },
    skip: { kind: 'residual', fromSide: 'top', toSide: 'top' },
  },
  components: {
    sublayer: {
      params: { title: 'Sublayer', body: null, rows: 2 },
      node: {
        id: 's',
        kind: 'stack',
        title: '{{title}}',
        children: [
          { id: 'f', kind: 'module', label: '{{body}}', role: 'trainable' },
          { id: 'add', kind: 'op', symbol: '⊕' },
          { id: 'norm', kind: 'tensor', label: 'Norm {{title}}', rows: '{{rows}}' },
        ],
      },
      edges: [{ from: 'f', to: 'add' }, { id: 'out', from: 'add', to: 'norm' }],
    },
  },
  root: {
    id: 'enc',
    kind: 'row',
    children: [
      { id: 'x', kind: 'io', label: 'x', class: 'frozenEncoder', role: 'primary' },
      { use: 'sublayer', id: 'attn', with: { title: 'Attention', body: 'Multi-Head Attention', rows: 3 } },
      { use: 'sublayer', id: 'ffn', with: { body: 'Feed-Forward' }, role: 'aux' },
    ],
  },
  edges: [
    { from: 'x', to: 'attn.f' },
    { from: 'attn.norm', to: 'ffn.f', class: 'skip' },
  ],
};

describe('styles and components', () => {
  it('expands instances with prefixed ids, substituted parameters and their own edges', () => {
    const { spec, validation } = validateFigureSpec(COMPONENT_SPEC);
    expect(validation.errors).toEqual([]);
    expect(ids(spec!.root)).toEqual(['enc', 'x', 'attn', 'attn.f', 'attn.add', 'attn.norm', 'ffn', 'ffn.f', 'ffn.add', 'ffn.norm']);
    const root = spec!.root as ContainerNode;
    const attn = root.children[1] as ContainerNode;
    expect(attn.title).toBe('Attention');
    expect(attn.children[0]).toMatchObject({ label: 'Multi-Head Attention', role: 'trainable' });
    // a whole-string placeholder takes the argument's type; defaults fill what is not passed
    expect(attn.children[2]).toMatchObject({ label: 'Norm Attention', rows: 3 });
    const ffn = root.children[2] as ContainerNode;
    expect(ffn).toMatchObject({ title: 'Sublayer', role: 'aux' });
    expect(ffn.children[2]).toMatchObject({ rows: 2 });
    // spec edges first, then component edges with prefixed ids and endpoints
    expect(spec!.edges.map((e) => [e.id, e.from, e.to])).toEqual([
      [undefined, 'x', 'attn.f'],
      [undefined, 'attn.norm', 'ffn.f'],
      ['attn.edge_0', 'attn.f', 'attn.add'],
      ['attn.out', 'attn.add', 'attn.norm'],
      ['ffn.edge_0', 'ffn.f', 'ffn.add'],
      ['ffn.out', 'ffn.add', 'ffn.norm'],
    ]);
  });

  it('applies styles under fields written on the node, on nodes and edges', () => {
    const { spec } = validateFigureSpec(COMPONENT_SPEC);
    const x = (spec!.root as ContainerNode).children[0];
    expect(x).toMatchObject({ role: 'primary', icon: 'frozen' });
    expect(spec!.edges[1]).toMatchObject({ kind: 'residual', fromSide: 'top', toSide: 'top' });
    expect(JSON.stringify(spec)).not.toContain('"class"');
  });

  it('later classes override earlier ones', () => {
    const { spec } = validateFigureSpec({
      meta: { claim: 'c' },
      styles: { a: { role: 'frozen', badge: 'A' }, b: { role: 'trainable' } },
      root: { id: 'm', kind: 'module', label: 'M', class: ['a', 'b'] },
    });
    expect(spec!.root).toMatchObject({ role: 'trainable', badge: 'A' });
  });

  it('points errors inside an instance at the template line or at the argument', () => {
    const text = JSON.stringify(
      {
        meta: { claim: 'c' },
        components: {
          box: { params: ['role'], node: { id: 'b', kind: 'panel', title: 'B', children: [{ id: 'm', kind: 'modul', label: 'M', role: '{{role}}' }] } },
          box2: { params: ['role'], node: { id: 'b', kind: 'module', label: 'M', role: '{{role}}' } },
        },
        root: {
          id: 'r',
          kind: 'row',
          children: [
            { use: 'box', id: 'one', with: { role: 'trainable' } },
            { use: 'box2', id: 'two', with: { role: 'trainble' } },
          ],
        },
      },
      null,
      2,
    );
    const parsed = parseSourceText(text, { file: 'c.json' });
    const v = validateFigureSpec(parsed.value, { locations: parsed.locations }).validation;
    const lines = text.split('\n');
    // line:column of a value in the pretty-printed text
    const at = (needle: string, value: string) => {
      const i = lines.findIndex((l) => l.includes(needle));
      return `${i + 1}:${lines[i].indexOf(value) + 1}`;
    };
    expect(v.errors).toEqual([
      `c.json:${at('"kind": "modul"', '"modul"')}: components.box.node.children[0].kind [modul "one.m", instance "one" of component "box"]: unknown kind "modul"; did you mean "module"?`,
      `c.json:${at('"role": "trainble"', '"trainble"')}: root.children[1].with.role [module "two", argument "role" of instance "two"]: invalid role "trainble"; did you mean "trainable"?`,
    ]);
  });

  it('reports unknown components, styles, parameters and arguments with suggestions', () => {
    const v = validateFigureSpec({
      meta: { claim: 'c' },
      styles: { frozenEncoder: { role: 'frozen', colour: 'red' } },
      components: { block: { params: { title: 'T' }, node: { id: 'b', kind: 'panel', title: '{{titel}}', children: [{ id: 'm', kind: 'module', label: 'M' }] } } },
      root: {
        id: 'r',
        kind: 'row',
        children: [
          { use: 'blok', id: 'a' },
          { use: 'block', id: 'b', with: { tittle: 'x' } },
          { use: 'block', id: 'c' },
          { id: 'd', kind: 'module', label: 'D', class: 'frozenEncodr' },
          { use: 'block', id: 'e', kind: 'panel' },
        ],
      },
    }).validation;
    expect(v.errors).toEqual([
      'root.children[0].use: unknown component "blok"; did you mean "block"?',
      'root.children[1].with.tittle: component "block" has no parameter "tittle"; did you mean "title"?',
      'components.block.node.title: unknown parameter "titel" in component "block"; did you mean "title"?',
      'root.children[3].class: unknown style "frozenEncodr"; did you mean "frozenEncoder"?',
      'root.children[4].kind: a component instance has no "kind": the component defines it',
      'styles.frozenEncoder.colour: style "frozenEncoder" sets unknown field "colour"; a style holds fields of nodes or edges (role, emphasis, frame, kind of an edge, …)',
    ]);
  });

  it('detects component cycles and bounds the nesting depth', () => {
    const cyc = validateFigureSpec({
      meta: { claim: 'c' },
      components: {
        a: { node: { id: 'x', kind: 'row', children: [{ use: 'b', id: 'y' }] } },
        b: { node: { id: 'x', kind: 'row', children: [{ use: 'a', id: 'z' }] } },
      },
      root: { use: 'a', id: 'top' },
    }).validation;
    expect(cyc.errors).toEqual(['components.b.node.children[0].use: component cycle: a → b → a']);

    const components: Record<string, unknown> = { c0: { node: { id: 'leaf', kind: 'module', label: 'L' } } };
    for (let i = 1; i <= 9; i++) components[`c${i}`] = { node: { id: 'w', kind: 'row', children: [{ use: `c${i - 1}`, id: `n${i}` }] } };
    const deep = validateFigureSpec({ meta: { claim: 'c' }, components, root: { use: 'c9', id: 'top' } }).validation;
    expect(deep.errors[0]).toContain('components nest deeper than 8 levels');
  });

  it('rejects a style that would set identity or structure', () => {
    const v = validateFigureSpec({
      meta: { claim: 'c' },
      styles: { bad: { kind: 'io', id: 'q' } },
      root: { id: 'm', kind: 'module', label: 'M', class: 'bad' },
    }).validation;
    expect(v.errors).toContain('styles.bad.kind: a style cannot set "kind" on a node');
    expect(v.errors).toContain('styles.bad.id: a style cannot set "id" on a node');
  });

  it('does not modify its input', () => {
    const input = structuredClone(COMPONENT_SPEC);
    expandFigureSpec(input);
    expect(input).toEqual(COMPONENT_SPEC);
  });

  it('loads a component library named by a2f.config.json and embeds what it uses', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2f-lib-'));
    fs.writeFileSync(path.join(dir, 'a2f.config.json'), JSON.stringify({ palette: 'showlab', components: 'lib/parts.json' }));
    fs.mkdirSync(path.join(dir, 'lib'));
    fs.writeFileSync(
      path.join(dir, 'lib/parts.json'),
      JSON.stringify(
        {
          styles: { hot: { role: 'trainable' }, unused: { role: 'aux' } },
          components: {
            enc: { params: ['name'], node: { id: 'e', kind: 'trapezoid', label: '{{name}}', clas: 'x' } },
            other: { node: { id: 'o', kind: 'io', label: 'O' } },
          },
        },
        null,
        2,
      ),
    );
    fs.writeFileSync(
      path.join(dir, 'spec.json'),
      JSON.stringify({ meta: { claim: 'c' }, root: { id: 'r', kind: 'row', children: [{ use: 'enc', id: 'v', with: { name: 'ViT' } }, { id: 'm', kind: 'module', label: 'M', class: 'hot' }] } }),
    );
    const loaded = loadSpecFile(path.join(dir, 'spec.json'));
    expect(Object.keys(loaded.library!.components!)).toEqual(['enc', 'other']);

    // An error inside the library points into the library file.
    const bad = compileFigureSpec(loaded.raw, { source: { locations: loaded.locations, library: loaded.library } });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.validation.errors[0]).toMatch(/lib[/\\]parts\.json:\d+:\d+: components\.enc\.node\.clas .*unknown field "clas" on trapezoid; did you mean "class"\?/);

    fs.writeFileSync(
      path.join(dir, 'lib/parts.json'),
      JSON.stringify({ styles: { hot: { role: 'trainable' }, unused: { role: 'aux' } }, components: { enc: { params: ['name'], node: { id: 'e', kind: 'trapezoid', label: '{{name}}' } }, other: { node: { id: 'o', kind: 'io', label: 'O' } } } }),
    );
    const again = loadSpecFile(path.join(dir, 'spec.json'));
    const compiled = compileFigureSpec(again.raw, { source: { library: again.library } });
    expect(compiled.ok).toBe(true);
    if (compiled.ok) {
      // The figure embeds the spec plus exactly the library definitions it uses.
      const embedded = extractEmbeddedSpec(compiled.svg).spec as Record<string, Record<string, unknown>>;
      expect(Object.keys(embedded.components)).toEqual(['enc']);
      expect(Object.keys(embedded.styles)).toEqual(['hot']);
      const standalone = compileFigureSpec(embedded);
      expect(standalone.ok && standalone.svg).toBe(compiled.svg);
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('compiles the components example of the docs', () => {
    const compiled = compileFigureSpec({
      meta: { claim: 'Sublayers' },
      components: {
        sublayer: {
          params: { title: 'Sublayer', body: null },
          node: {
            id: 's',
            kind: 'stack',
            title: '{{title}}',
            children: [
              { id: 'f', kind: 'module', label: '{{body}}', role: 'trainable' },
              { id: 'add', kind: 'op', symbol: '⊕' },
              { id: 'norm', kind: 'module', label: 'LayerNorm' },
            ],
          },
          edges: [{ from: 'f', to: 'add' }, { from: 'add', to: 'norm' }],
        },
      },
      root: {
        id: 'enc',
        kind: 'row',
        children: [
          { use: 'sublayer', id: 'attn', with: { title: 'Attention', body: 'Multi-Head Attention' } },
          { use: 'sublayer', id: 'ffn', with: { body: 'Feed-Forward' } },
        ],
      },
      edges: [{ from: 'attn.norm', to: 'ffn.f' }],
    });
    expect(compiled.ok, compiled.ok ? '' : compiled.validation.errors.join('\n')).toBe(true);
  });
});

describe('expansion size', () => {
  /** `levels` nested components, each a row of `fan` instances of the next; the last is a module. */
  const nested = (levels: number, fan: number) => {
    const components: Record<string, unknown> = {};
    for (let k = 1; k <= levels; k++) {
      components[`c${k}`] =
        k === levels
          ? { node: { id: 'm', kind: 'module', label: 'M' } }
          : { node: { id: 'r', kind: 'row', children: Array.from({ length: fan }, (_, i) => ({ use: `c${k + 1}`, id: `i${i}` })) } };
    }
    return { meta: { claim: 'c' }, components, root: { use: 'c1', id: 'top' } };
  };

  it('stops at the instance that would pass the node limit, with one located error', () => {
    const spec = nested(8, 3); // 3^7 = 2187 modules
    expect(JSON.stringify(spec).length).toBeLessThan(1100);
    const t0 = Date.now();
    const expanded = expandFigureSpec(spec);
    const limit = expanded.errors.filter((e) => e.code === 'component_expansion_limit');
    expect(limit).toHaveLength(1);
    // At the "use" of the instance (in a component's template) that crossed the limit.
    expect(limit[0].path).toEqual(['components', 'c5', 'node', 'children', 1, 'use']);
    expect(limit[0].message).toContain('more than 2000 nodes');
    const { validation } = validateFigureSpec(spec);
    expect(validation.valid).toBe(false);
    expect(validation.errors.filter((e) => e.includes('more than 2000 nodes'))).toHaveLength(1);
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it('expands a nested spec below the limit', () => {
    const expanded = expandFigureSpec(nested(6, 3)); // 243 modules
    expect(expanded.errors).toEqual([]);
  });
});
