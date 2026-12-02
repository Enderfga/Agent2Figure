import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { ROOT, ensureBuilt, runCli, tmpDir } from './cli-helpers.js';

/**
 * Every `a2f …` / `node dist/bin/cli.js …` command written in the README, docs and the agent skill
 * must name a real subcommand and only options that subcommand declares.
 */

const DOCS = [
  'README.md',
  ...fs.readdirSync(path.join(ROOT, 'docs')).filter((f) => f.endsWith('.md')).map((f) => `docs/${f}`),
  'skills/agent2figure/SKILL.md',
];

interface DocCommand {
  file: string;
  text: string;
  sub: string;
  flags: string[];
}

function documentedCommands(): DocCommand[] {
  const out: DocCommand[] = [];
  for (const file of DOCS) {
    const md = fs.readFileSync(path.join(ROOT, file), 'utf-8');
    const candidates: string[] = [];
    for (const block of md.matchAll(/```[a-z]*\n([\s\S]*?)```/g)) {
      candidates.push(...block[1].replace(/\\\n\s*/g, ' ').split('\n'));
    }
    for (const span of md.matchAll(/`([^`\n]+)`/g)) candidates.push(span[1]);
    for (const raw of candidates) {
      const m = raw.trim().match(/^(?:a2f|node dist\/bin\/cli\.js)\s+(.*)$/);
      if (!m) continue;
      const text = m[1].replace(/#.*$/, '').trim();
      const tokens = text.replace(/[[\]]/g, ' ').match(/"[^"]*"|\S+/g) ?? [];
      const sub = tokens[0];
      if (!sub || sub.startsWith('-') || sub.startsWith('<')) continue;
      const flags = tokens.filter((t) => /^--?[A-Za-z]/.test(t)).map((t) => t.split('=')[0]);
      out.push({ file, text, sub, flags });
    }
  }
  return out;
}

beforeAll(() => ensureBuilt(), 240_000);

describe('documented CLI commands', () => {
  const commands = documentedCommands();

  it('finds the documented commands', () => {
    expect(commands.length).toBeGreaterThan(10);
    expect(commands.some((c) => c.sub === 'steer')).toBe(true);
  });

  it('use real subcommands and declared options', () => {
    const helpCache = new Map<string, string>();
    const problems: string[] = [];
    for (const c of commands) {
      if (!helpCache.has(c.sub)) {
        const r = runCli([c.sub, '--help']);
        helpCache.set(c.sub, r.status === 0 ? r.stdout : '');
      }
      const help = helpCache.get(c.sub)!;
      if (!help) {
        problems.push(`${c.file}: unknown subcommand in \`${c.text}\``);
        continue;
      }
      const declared = new Set([...help.matchAll(/(?:^|[\s,])(--?[A-Za-z][\w-]*)/gm)].map((m) => m[1]));
      declared.add('--help');
      for (const f of c.flags) {
        if (!declared.has(f)) problems.push(`${c.file}: \`${c.sub}\` has no option ${f} (in \`${c.text}\`)`);
      }
    }
    expect(problems).toEqual([]);
  }, 120_000);

  it('use plain words and the aspect-ratio band the audit applies', () => {
    const subs = [...runCli(['--help']).stdout.matchAll(/^ {2}([a-z][\w-]*)/gm)].map((m) => m[1]).filter((s) => s !== 'help');
    expect(subs).toContain('restore-best');
    const texts: Array<[string, string]> = [
      ['a2f --help', runCli(['--help']).stdout],
      ...subs.map((sub): [string, string] => [`a2f ${sub} --help`, runCli([sub, '--help']).stdout]),
      ...DOCS.map((f): [string, string] => [f, fs.readFileSync(path.join(ROOT, f), 'utf-8')]),
    ];
    // Paper notation and internal stage names mean nothing to a reader of the help or the docs.
    for (const [where, text] of texts) expect(text, where).not.toMatch(/\bE_ext\b|\bG_best\b|\bTrack [AB]\b/);
    const wf = JSON.parse(runCli(['generate', '-c', 'x', '-o', tmpDir('docs-wf'), '--explore', '--dry-run']).stdout);
    const prompts = JSON.stringify(wf);
    const skill = fs.readFileSync(path.join(ROOT, 'skills/agent2figure/SKILL.md'), 'utf-8');
    for (const [where, text] of [
      ['workflow prompts', prompts],
      ['SKILL.md', skill],
    ]) {
      const bands = [...text.matchAll(/(\d\.\d)\s*[–-]\s*(\d\.\d):1/g)].map((m) => `${m[1]}–${m[2]}`);
      expect(bands.length, where).toBeGreaterThan(0);
      expect(new Set(bands), where).toEqual(new Set(['1.9–3.2']));
    }
  }, 120_000);

  it('use only options of the command a SKILL.md section is about when they name a bare flag', () => {
    // A bare `--flag` in the agent skill belongs to the commands of its section (between headings),
    // or to `compile` when the section names none: `--density` there is an option of generate only.
    const md = fs.readFileSync(path.join(ROOT, 'skills/agent2figure/SKILL.md'), 'utf-8');
    const declared = new Map<string, Set<string>>();
    const flagsOf = (sub: string) => {
      if (!declared.has(sub)) {
        const r = runCli([sub, '--help']);
        declared.set(sub, new Set([...r.stdout.matchAll(/(?:^|[\s,])(--[A-Za-z][\w-]*)/gm)].map((m) => m[1])));
      }
      return declared.get(sub)!;
    };
    const problems: string[] = [];
    let bare = 0;
    for (const section of md.split(/^#{1,6} /m)) {
      const subs = [...new Set([...section.matchAll(/(?:^|[`\s])a2f\s+([a-z][\w-]*)/gm)].map((m) => m[1]))];
      const owners = subs.length > 0 ? subs : ['compile'];
      for (const span of section.matchAll(/`(--[A-Za-z][\w-]*)[^`]*`/g)) {
        bare++;
        if (!owners.some((sub) => flagsOf(sub).has(span[1]))) {
          problems.push(`\`${span[0].slice(1, -1)}\` is not an option of ${owners.map((o) => `a2f ${o}`).join(' / ')} (section "${section.split('\n')[0]}")`);
        }
      }
    }
    expect(bare).toBeGreaterThan(5);
    expect(problems).toEqual([]);
  }, 120_000);
});
