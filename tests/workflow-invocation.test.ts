import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildAgent2FigureWorkflowSpec, resolveCliInvocation, WORKFLOW_ENGINES } from '../src/index.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe.skipIf(process.platform === 'win32')('workflow CLI invocation', () => {
  it('uses the PATH entry that points at this Node, not its versioned install path', () => {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'a2f-bin-'));
    dirs.push(bin);
    fs.symlinkSync(process.execPath, path.join(bin, 'node'));
    const cli = path.join(bin, 'cli.js');
    fs.writeFileSync(cli, '');
    const inv = resolveCliInvocation(cli, { PATH: bin });
    expect(inv.nodeBin).toBe(path.join(bin, 'node'));
    expect(inv.cliPath).toBe(fs.realpathSync(cli));
    expect(inv.shellCommand).toContain(fs.realpathSync(cli));

    // a2f on PATH that resolves to this CLI is what agents are told to run.
    fs.symlinkSync(cli, path.join(bin, 'a2f'));
    expect(resolveCliInvocation(cli, { PATH: bin }).shellCommand).toBe('a2f');
    // Without a matching PATH entry the running binary is used.
    expect(resolveCliInvocation(cli, { PATH: '' }).nodeBin).toBe(process.execPath);
  });

  it('passes width and venue to every compile and validates engines', () => {
    const wf = buildAgent2FigureWorkflowSpec({
      caption: 'x',
      evidenceUnits: [],
      workDir: os.tmpdir(),
      cliBinPath: path.join(os.tmpdir(), 'cli.js'),
      targetWidthMm: 89,
      venue: 'nature_1col',
      maxRounds: 2,
    }) as { nodes: Array<{ id: string; contract?: { checks: Array<{ spec: { args?: string[] } }> } }> };
    const compiles = wf.nodes
      .flatMap((n) => n.contract?.checks ?? [])
      .map((c) => c.spec.args ?? [])
      .filter((a) => a[1] === 'compile');
    expect(compiles).toHaveLength(2);
    for (const args of compiles) expect(args).toEqual(expect.arrayContaining(['--width-mm', '89', '--venue', 'nature_1col']));
    expect([...WORKFLOW_ENGINES]).toEqual(['claude', 'codex', 'agy', 'grok', 'opencode']);
  });

  it('gives every agent the venue and its minimum font in the commands it runs', () => {
    type Node = { id: string; prompt?: string; agents?: Array<{ prompt: string }> };
    const prompts = (wf: { nodes: Node[] }) => wf.nodes.flatMap((n) => [...(n.prompt ? [n.prompt] : []), ...(n.agents ?? []).map((a) => a.prompt)]);
    const commandsIn = (text: string) => text.split('\n').filter((l) => / (compile|patch) "/.test(l));
    for (const explore of [false, true]) {
      const wf = buildAgent2FigureWorkflowSpec({
        caption: 'x',
        evidenceUnits: [],
        workDir: os.tmpdir(),
        cliBinPath: path.join(os.tmpdir(), 'cli.js'),
        targetWidthMm: 89,
        venue: 'nature_1col',
        interactiveGate: true,
        exploreSkeletons: explore,
      }) as { nodes: Node[] };
      const commands = prompts(wf).flatMap(commandsIn);
      // planner (or three explore candidates), human steer and patcher
      expect(commands.length).toBe(explore ? 5 : 3);
      for (const c of commands) expect(c).toMatch(/--width-mm 89 --venue nature_1col\b/);
      const all = prompts(wf).join('\n');
      expect(all).not.toMatch(/>= ?7 ?pt/);
      expect(all).toContain('>= 6 pt at 89 mm');
    }
    // Without a venue: the width alone, and the minimum the caller resolved (a2f.config.json).
    const plain = buildAgent2FigureWorkflowSpec({
      caption: 'x',
      evidenceUnits: [],
      workDir: os.tmpdir(),
      cliBinPath: path.join(os.tmpdir(), 'cli.js'),
      targetWidthMm: 254,
      minFontPt: 10,
    }) as { nodes: Node[] };
    const planner = plain.nodes.find((n) => n.id === 'planner')!.prompt!;
    expect(commandsIn(planner)[0]).toMatch(/--width-mm 254$/);
    expect(planner).toContain('>= 10 pt at 254 mm');
  });
});
