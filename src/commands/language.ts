import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { Command } from 'commander';
import { type CompileOptions, compileFigureSpec } from '../compiler/index.js';
import { COMPILER_VERSION, SPEC_DIR_ATTRIBUTE, findEmbeddedSource } from '../spec/embed.js';
import { suggest } from '../spec/errors.js';
import { buildFigureSpecJsonSchema } from '../spec/json-schema.js';
import { explainKind, nodeKinds, KIND_DOCS } from '../spec/reference.js';

/**
 * Language commands: `explain` (fields of a node kind), `extract` (the spec embedded in a compiled
 * SVG) and `verify` (recompile that spec and compare byte for byte). The JSON Schema and the
 * minimal template are library functions here (buildFigureSpecJsonSchema, writeMinimalTemplate)
 * for the CLI's `schema` and `init` commands and the MCP server.
 */

/** `a2f init minimal`: the smallest useful spec (the one in docs/figurespec.md), with editor support. */
export const MINIMAL_SPEC_TEXT = `{
  "$schema": "./figurespec.schema.json", // optional: editor autocomplete (see "Editor support")
  "meta": { "claim": "An encoder maps images to latents that a decoder reconstructs." },
  "root": {
    "id": "main", "kind": "row",
    "children": [
      { "id": "img", "kind": "io", "label": "Image x" },
      { "id": "enc", "kind": "trapezoid", "label": "Encoder", "dir": "compress", "role": "trainable" },
      { "id": "z", "kind": "tensor", "label": "Latent z", "shape": "tokens" },
      { "id": "dec", "kind": "trapezoid", "label": "Decoder", "dir": "expand", "role": "trainable" }
    ]
  },
  "edges": [
    { "from": "img", "to": "enc" },
    { "from": "enc", "to": "z" },
    { "from": "z", "to": "dec" }
  ]
}
`;

/** Writes the minimal spec and, next to it, the JSON Schema its `$schema` points at. */
export function writeMinimalTemplate(dest: string): string[] {
  const schemaPath = path.join(path.dirname(dest), 'figurespec.schema.json');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, MINIMAL_SPEC_TEXT, 'utf-8');
  fs.writeFileSync(schemaPath, `${JSON.stringify(buildFigureSpecJsonSchema(), null, 2)}\n`, 'utf-8');
  return [dest, schemaPath];
}

/** The spec embedded in an SVG, decoded; or an error message. */
export function extractEmbeddedSpec(svg: string): {
  spec?: unknown;
  compilerVersion?: string;
  options: Record<string, unknown>;
  /** Where the spec's relative files were, relative to the SVG's directory (when not that directory). */
  specDir?: string;
  error?: string;
} {
  const found = findEmbeddedSource(svg);
  if (!found) {
    return {
      options: {},
      error: 'no embedded FigureSpec (<metadata id="a2f-source">): the SVG was not compiled by Agent2Figure, or by a version before source embedding',
    };
  }
  if (found.encoding && found.encoding !== 'gzip+base64') return { options: {}, error: `unsupported source encoding "${found.encoding}"` };
  let options: Record<string, unknown> = {};
  try {
    options = found.attributes['data-a2f-options'] ? (JSON.parse(found.attributes['data-a2f-options']) as Record<string, unknown>) : {};
  } catch {
    options = {};
  }
  const specDir = found.attributes[SPEC_DIR_ATTRIBUTE];
  try {
    const text = gunzipSync(Buffer.from(found.payload, 'base64')).toString('utf-8');
    return { spec: JSON.parse(text), compilerVersion: found.compilerVersion, options, ...(specDir ? { specDir } : {}) };
  } catch (err) {
    return { options, compilerVersion: found.compilerVersion, error: `the embedded source is corrupt: ${(err as Error).message}` };
  }
}

/**
 * The directory `verify` reads asset and symbol files from. `--spec-dir` (the caller's own choice)
 * is used as given. Otherwise the SVG is untrusted input, so the directory it records is followed
 * only when it is relative and stays inside the SVG's own directory (symbolic links resolved); a
 * path that climbs out with `..`, or an absolute one (the compiler never writes those), is not
 * followed: files are then read from the SVG's directory, and `note` says so.
 */
export function verifySpecDir(svgPath: string, recorded?: string, explicit?: string): { dir: string; note?: string } {
  if (explicit !== undefined) return { dir: path.resolve(explicit) };
  const svgDir = path.dirname(path.resolve(svgPath));
  if (!recorded) return { dir: svgDir };
  const refused = (why: string) => ({
    dir: svgDir,
    note:
      `the SVG records its spec directory as ${JSON.stringify(recorded)}, which ${why}; asset and symbol files are read from ` +
      `${svgDir} instead (pass --spec-dir to read them from another directory)`,
  });
  if (path.isAbsolute(recorded)) return refused('is an absolute path');
  const dir = path.resolve(svgDir, recorded);
  const inside = (root: string, p: string) => {
    const rel = path.relative(root, p);
    return rel === '' || (!path.isAbsolute(rel) && rel.split(/[\\/]/)[0] !== '..');
  };
  if (!inside(svgDir, dir)) return refused("is outside the SVG's own directory");
  let real: string;
  try {
    real = fs.realpathSync(dir);
  } catch {
    return refused('does not exist');
  }
  if (!inside(fs.realpathSync(svgDir), real)) return refused("leads outside the SVG's own directory through a symbolic link");
  return { dir };
}

function firstDifference(a: string, b: string): string {
  const al = a.split('\n');
  const bl = b.split('\n');
  for (let i = 0; i < Math.max(al.length, bl.length); i++) {
    if (al[i] === bl[i]) continue;
    const x = al[i] ?? '';
    const y = bl[i] ?? '';
    let c = 0;
    while (c < x.length && c < y.length && x[c] === y[c]) c++;
    const clip = (s: string) => `${c > 40 ? '…' : ''}${s.slice(Math.max(0, c - 40), c + 80)}`;
    return `line ${i + 1}, column ${c + 1}:\n    file:       ${clip(x)}\n    recompiled: ${clip(y)}`;
  }
  return 'no differing line found';
}

export function registerLanguageCommands(program: Command): void {
  program
    .command('explain [kind]')
    .description('Describe the fields of a node kind; without a kind, list every kind')
    .action((kind?: string) => {
      if (!kind) {
        for (const k of nodeKinds()) console.log(`  ${k.padEnd(12)}${KIND_DOCS[k] ?? ''}`);
        return;
      }
      const text = explainKind(kind);
      if (!text) {
        const s = suggest(kind, nodeKinds());
        console.error(`Unknown kind "${kind}"${s ? `; did you mean "${s}"? ` : '. '}Kinds: ${nodeKinds().join(', ')}`);
        process.exitCode = 1;
        return;
      }
      console.log(text);
    });

  program
    .command('extract <svg>')
    .description('Recover the FigureSpec embedded in a compiled SVG (the figure in a paper repository is its own source)')
    .option('-o, --out <file>', 'Write the spec to this file instead of stdout')
    .action((svgFile: string, opts: { out?: string }) => {
      let svg: string;
      try {
        svg = fs.readFileSync(path.resolve(svgFile), 'utf-8');
      } catch (err) {
        console.error(`Cannot read ${svgFile}: ${(err as Error).message}`);
        process.exitCode = 2;
        return;
      }
      const got = extractEmbeddedSpec(svg);
      if (got.error || got.spec === undefined) {
        console.error(`${svgFile}: ${got.error}`);
        process.exitCode = 1;
        return;
      }
      const text = `${JSON.stringify(got.spec, null, 2)}\n`;
      if (opts.out) {
        fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
        fs.writeFileSync(path.resolve(opts.out), text, 'utf-8');
        console.log(`Extracted FigureSpec (compiled by agent2figure ${got.compilerVersion ?? '?'}) -> ${opts.out}`);
      } else {
        process.stdout.write(text);
      }
    });

  program
    .command('verify <svg>')
    .description('Recompile the FigureSpec embedded in an SVG with this compiler and check the output is byte-identical')
    .option(
      '--spec-dir <dir>',
      "Directory asset and symbol files are read from (default: the one the SVG records, if it is inside the SVG's own directory; else the SVG's directory)",
    )
    .option('--json', 'Machine-readable result')
    .action((svgFile: string, opts: { specDir?: string; json?: boolean }) => {
      const abs = path.resolve(svgFile);
      let svg: string;
      try {
        svg = fs.readFileSync(abs, 'utf-8');
      } catch (err) {
        console.error(`Cannot read ${svgFile}: ${(err as Error).message}`);
        process.exitCode = 2;
        return;
      }
      const got = extractEmbeddedSpec(svg);
      if (got.error || got.spec === undefined) {
        if (opts.json) console.log(JSON.stringify({ ok: false, error: got.error }, null, 2));
        else console.error(`${svgFile}: ${got.error}`);
        process.exitCode = 1;
        return;
      }
      const svgDir = path.dirname(abs);
      // A recorded spec directory is only a default, followed while it stays inside the SVG's directory: --spec-dir wins.
      const { dir: specDir, note } = verifySpecDir(abs, got.specDir, opts.specDir);
      if (note && !opts.json) console.error(`${svgFile}: ${note}`);
      // The SVG is untrusted input: its asset and symbol files are read only inside the spec directory.
      const compileOpts: CompileOptions = {
        assetBaseDir: specDir,
        hrefBaseDir: svgDir,
        confineTo: specDir,
        embedAssets: got.options.embedAssets === 'link' ? 'link' : 'inline',
        xray: got.options.xray === true,
        grayscale: got.options.grayscale === true,
      };
      const compiled = compileFigureSpec(got.spec, compileOpts);
      const versionNote =
        got.compilerVersion && got.compilerVersion !== COMPILER_VERSION
          ? `compiled by agent2figure ${got.compilerVersion}, this is ${COMPILER_VERSION}`
          : `agent2figure ${COMPILER_VERSION}`;
      if (!compiled.ok) {
        if (opts.json) console.log(JSON.stringify({ ok: false, compilerVersion: got.compilerVersion, errors: compiled.validation.errors }, null, 2));
        else {
          console.error(`${svgFile}: the embedded spec no longer compiles (${versionNote}):`);
          for (const e of compiled.validation.errors) console.error(`  - ${e}`);
        }
        process.exitCode = 1;
        return;
      }
      // Where the files were found is a hint, not part of the figure: it is left out of the comparison.
      const withoutSpecDir = (s: string) => s.replace(new RegExp(` ${SPEC_DIR_ATTRIBUTE}="[^"]*"`), '');
      const identical = withoutSpecDir(compiled.svg) === withoutSpecDir(svg);
      if (opts.json) {
        console.log(
          JSON.stringify({ ok: identical, compilerVersion: got.compilerVersion, currentVersion: COMPILER_VERSION, specDir, ...(note ? { note } : {}) }, null, 2),
        );
      } else if (identical) {
        console.log(`${svgFile}: verified — recompiling its embedded spec gives the same bytes (${versionNote})`);
      } else {
        console.error(`${svgFile}: differs from a fresh compile of its embedded spec (${versionNote})`);
        console.error(`  first difference at ${firstDifference(withoutSpecDir(svg), withoutSpecDir(compiled.svg))}`);
        console.error(`  (asset and symbol files were read from ${specDir}; --spec-dir sets another directory)`);
      }
      if (!identical) process.exitCode = 1;
    });
}
