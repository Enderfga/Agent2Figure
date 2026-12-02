import { describe, expect, it } from 'vitest';
import { validateFigureSpec } from '../src/index.js';

/** Legend coverage: an explicit legend is held only to what it sets out to explain. */

function coverage(spec: Record<string, unknown>): string[] {
  const { validation } = validateFigureSpec({ meta: { claim: 'c' }, ...spec });
  expect(validation.valid, validation.errors.join('\n')).toBe(true);
  return validation.diagnostics.filter((d) => d.code === 'legend_coverage').map((d) => d.message);
}

const root = {
  id: 'p',
  kind: 'panel',
  title: 'Stage',
  role: 'aux',
  children: [
    { id: 'enc', kind: 'module', label: 'Encoder', role: 'trainable' },
    { id: 'tok', kind: 'token_seq', label: 'Tokens', groups: [{ count: 2, role: 'accent' }] },
    { id: 'dec', kind: 'module', label: 'Decoder', role: 'frozen' },
  ],
};
const edges = [
  { from: 'enc', to: 'tok', kind: 'cond' },
  { from: 'tok', to: 'dec', kind: 'ema' },
];

describe('legend coverage', () => {
  it('a legend of edge kinds only says nothing about roles', () => {
    expect(coverage({ root, edges, legend: [{ label: 'Conditioning', edgeKind: 'cond' }, { label: 'EMA', edgeKind: 'ema' }] })).toEqual([]);
  });

  it('a legend of roles still names the edge kinds it leaves out', () => {
    expect(coverage({ root, edges, legend: [{ label: 'Trainable', role: 'trainable' }, { label: 'Frozen', role: 'frozen' }] })).toEqual([
      'the legend has no entry for edge kind "cond", which edges use',
      'the legend has no entry for edge kind "ema", which edges use',
    ]);
  });

  it('asks only for the roles leaves are filled with, not container frames or token groups', () => {
    expect(coverage({ root, edges, legend: [{ label: 'Trainable', role: 'trainable' }, { label: 'C', edgeKind: 'cond' }, { label: 'E', edgeKind: 'ema' }] })).toEqual([
      'the legend has no entry for role "frozen", which nodes use',
    ]);
  });

  it('lists edge kinds a legend with edge entries leaves out', () => {
    expect(coverage({ root, edges, legend: [{ label: 'Conditioning', edgeKind: 'cond' }] })).toEqual([
      'the legend has no entry for edge kind "ema", which edges use',
    ]);
  });

  it('an entry for the role of a container or a token group matches a node', () => {
    const legend = [
      { label: 'Trainable', role: 'trainable' },
      { label: 'Frozen', role: 'frozen' },
      { label: 'Stage', role: 'aux' },
      { label: 'Tokens', role: 'accent' },
      { label: 'Nothing', role: 'danger' },
    ];
    expect(coverage({ root, edges: [], legend })).toEqual(['the legend entry for role "danger" matches no node']);
  });
});
