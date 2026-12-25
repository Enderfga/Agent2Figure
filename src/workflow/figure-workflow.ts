import type { PaletteName } from '../compiler/palettes.js';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_MIN_FONT_PT } from '../compiler/figure-theme.js';
import { VENUE_PRESETS, type VenuePresetName } from '../compiler/palettes.js';
import { EvidenceUnit } from '../spec/schema.js';
import {
  buildColdReaderPrompt,
  buildExploreCandidatePrompt,
  buildHumanSteerPrompt,
  buildPatcherPrompt,
  buildPlannerPrompt,
  buildSkeletonSelectorPrompt,
  buildVisualReviewerPrompt,
  type PrintTargetParams,
  printTargetArgs,
} from './prompts.js';

/** Agent engines the workflow can run its planner, patcher and reviewer on (Claw Orchestrator engines). */
export const WORKFLOW_ENGINES = ['claude', 'codex', 'agy', 'grok', 'opencode'] as const;
export type WorkflowEngine = (typeof WORKFLOW_ENGINES)[number];

export interface CliInvocation {
  /** Node binary for verifier checks: a PATH entry for this Node when there is one (stable across upgrades). */
  nodeBin: string;
  /** Real path of the CLI entry (dist/bin/cli.js). */
  cliPath: string;
  /** Shell command agents type: `a2f` when PATH resolves it to this CLI, else `<node> "<cli.js>"`. */
  shellCommand: string;
}

function realpathOr(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

function findOnPath(name: string, env: NodeJS.ProcessEnv): string[] {
  const dirs = (env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean);
  const exts = process.platform === 'win32' ? (env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').concat(['']) : [''];
  const hits: string[] = [];
  for (const dir of dirs) {
    for (const ext of exts) {
      const cand = path.join(dir, name + ext.toLowerCase());
      try {
        if (fs.statSync(cand).isFile()) hits.push(cand);
      } catch {
        // not here
      }
    }
  }
  return hits;
}

function shellQuote(p: string): string {
  return /^[A-Za-z0-9_./:@%+=-]+$/.test(p) ? p : `"${p.replace(/(["\\$`])/g, '\\$1')}"`;
}

/**
 * How a workflow invokes this CLI. A durable clawo workflow can resume after Node is upgraded, so
 * the versioned install path in process.execPath (e.g. a Homebrew Cellar directory) is replaced by
 * the PATH entry that points at the same binary, and agents get `a2f` when it is on PATH.
 */
export function resolveCliInvocation(cliBinPath: string, env: NodeJS.ProcessEnv = process.env): CliInvocation {
  const cliPath = realpathOr(cliBinPath);
  const execReal = realpathOr(process.execPath);
  const nodeName = process.platform === 'win32' ? 'node.exe' : 'node';
  const nodeBin = findOnPath(nodeName, env).find((cand) => realpathOr(cand) === execReal) ?? process.execPath;
  const a2fOnPath = findOnPath('a2f', env).find((cand) => realpathOr(cand) === cliPath);
  const shellCommand = a2fOnPath ? 'a2f' : `${shellQuote(nodeBin)} ${shellQuote(cliPath)}`;
  return { nodeBin, cliPath, shellCommand };
}

export interface FigureWorkflowOptions {
  caption: string;
  evidenceUnits: EvidenceUnit[];
  workDir: string;
  cliBinPath: string;
  plannerEngine?: string;
  plannerModel?: string;
  reviewerEngine?: string;
  reviewerModel?: string;
  palette?: PaletteName;
  density?: 'compact' | 'balanced' | 'detailed';
  targetWidthMm?: number;
  /** Venue preset passed to every compile, so the minimum font size follows the venue too. */
  venue?: VenuePresetName;
  /** Minimum printed font size the run is held to (default: the venue's, else 7 pt). */
  minFontPt?: number;
  maxRounds?: number;
  maxBudgetUsd?: number;
  interactiveGate?: boolean;
  hybridAssets?: boolean;
  exploreSkeletons?: boolean;
  skipVisualReview?: boolean;
  refImagePath?: string;
}

/**
 * Builds a durable Claw Orchestrator (`clawo`) WorkflowSpec implementing Algorithm 1 of Agent2Figure:
 *   Planner -> [optional Human Gate] -> Runtime Geometry Verifier (AcceptanceContract)
 *     -> Cross-Family Cold Reader (fresh session) -> Cross-Family Harsh Visual Reviewer (fresh session)
 *     -> Review Gate Verifier -> Router -> Spec Patcher -> (loop up to maxRounds)
 *
 * Notice how the runtime's `verifier` nodes enforce deterministic checks (schema, zero overlap,
 * zero dangling endpoints, orthogonal routing, print-scale font size, review PASS) that the
 * agents cannot alter or self-grade.
 */
export function buildAgent2FigureWorkflowSpec(opts: FigureWorkflowOptions): Record<string, unknown> {
  const workDir = path.resolve(opts.workDir);
  const specPath = path.join(workDir, 'spec.json');
  const patchPath = path.join(workDir, 'patch.json');
  const outDir = path.join(workDir, 'out');
  const auditJsonPath = path.join(outDir, 'audit.json');
  const previewPngPath = path.join(outDir, 'figure.png');
  const grayPngPath = path.join(outDir, 'figure.gray.png');
  const coldPngPath = path.join(outDir, 'figure.cold.png');
  const reviewJsonPath = path.join(workDir, 'review.json');

  const palette = opts.palette ?? 'showlab';
  const density = opts.density ?? 'balanced';
  const targetWidthMm = opts.targetWidthMm ?? 174;
  const maxRounds = opts.maxRounds ?? 4;

  const plannerEngine = opts.plannerEngine ?? 'claude';
  const reviewerEngine = opts.reviewerEngine ?? (plannerEngine === 'agy' ? 'claude' : 'agy');

  // Verifier checks run `<node> <cli.js>` with absolute paths (no PATH assumptions in the check
  // environment); agents get the shorter shell command.
  const invocation = resolveCliInvocation(opts.cliBinPath);
  const nodeBin = invocation.nodeBin;
  const cliPath = invocation.cliPath;
  const cliCmd = invocation.shellCommand;
  // One print target for every compile and every prompt: the planner, the explore candidates, the
  // patcher and the steer step type the same flags the verifier runs.
  const target: PrintTargetParams = {
    targetWidthMm,
    venue: opts.venue,
    minFontPt: opts.minFontPt ?? (opts.venue ? VENUE_PRESETS[opts.venue].minFontPt : DEFAULT_MIN_FONT_PT),
  };
  const targetArgs = printTargetArgs(target);

  const compileCheckArgs = [
    cliPath,
    'compile',
    specPath,
    '--out-dir',
    outDir,
    '--audit',
    '--strict',
    ...targetArgs,
    ...(opts.hybridAssets ? ['--resolve-assets'] : []),
  ];

  const nodes: Array<Record<string, unknown>> = [];

  // 1. Semantic Planning — single planner OR parallel 3-archetype fanout exploration
  if (opts.exploreSkeletons) {
    const archetypes = [
      {
        name: 'panoramic_lr',
        guidance: 'Organize as a sleek panoramic left-to-right 3-stage pipeline at 1.9–3.2:1 (`row` of 3 dashed panels with horizontal encoder/decoder trapezoids and frameless math/flow primitives).',
      },
      {
        name: 'grid_2x2',
        guidance: 'Organize as a balanced 2x2 `grid` of four compact panels (a/b on top, c/d on bottom) ideal for multi-stage training/inference overviews.',
      },
      {
        name: 'divided_strip',
        guidance: 'Organize as an airy AnyFlow/MeanFlow-style open horizontal strip (`row` with `divider: "dashed"` and `frameless: true` visual primitives, avoiding nested card boxes).',
      },
    ];

    const candidates = archetypes.map((a) => {
      const cDir = path.join(workDir, 'candidates', a.name);
      return {
        name: a.name,
        specPath: path.join(cDir, 'spec.json'),
        outDir: path.join(cDir, 'out'),
        pngPath: path.join(cDir, 'out', 'figure.png'),
        auditPath: path.join(cDir, 'out', 'audit.json'),
        guidance: a.guidance,
      };
    });

    nodes.push({
      id: 'explore_skeletons',
      kind: 'fanout',
      cwd: workDir,
      prompt: `Explore distinct candidate FigureSpec skeletons for: ${opts.caption}`,
      workspaceLock: 'off',
      timeoutMs: 360_000,
      agentTimeoutMs: 240_000,
      agents: candidates.map((c) => ({
        name: c.name,
        engine: plannerEngine,
        ...(opts.plannerModel ? { model: opts.plannerModel } : {}),
        sandboxMode: 'workspace-write',
        prompt: buildExploreCandidatePrompt({
          archetypeName: c.name,
          archetypeGuidance: c.guidance,
          caption: opts.caption,
          evidenceUnits: opts.evidenceUnits,
          specPath: c.specPath,
          outDir: c.outDir,
          cliCmd,
          palette,
          density,
          target,
          hybridAssets: opts.hybridAssets,
          refImagePath: opts.refImagePath,
        }),
      })),
    });

    nodes.push({
      id: 'select_skeleton',
      kind: 'agent',
      engine: reviewerEngine,
      ...(opts.reviewerModel ? { model: opts.reviewerModel } : {}),
      cwd: workDir,
      inputs: ['explore_skeletons'],
      sandboxMode: 'workspace-write',
      timeoutMs: 180_000,
      prompt: buildSkeletonSelectorPrompt({
        candidates,
        winningSpecPath: specPath,
        caption: opts.caption,
      }),
    });
  } else {
    nodes.push({
      id: 'planner',
      kind: 'agent',
      engine: plannerEngine,
      ...(opts.plannerModel ? { model: opts.plannerModel } : {}),
      cwd: workDir,
      sandboxMode: 'workspace-write',
      timeoutMs: 300_000,
      prompt: buildPlannerPrompt({
        caption: opts.caption,
        evidenceUnits: opts.evidenceUnits,
        specPath,
        outDir,
        cliCmd,
        palette,
        density,
        target,
        hybridAssets: opts.hybridAssets,
        refImagePath: opts.refImagePath,
      }),
    });
  }

  // 2. Runtime Geometry Verifier (AcceptanceContract — agent cannot write or bypass)
  nodes.push({
    id: 'verify_geometry',
    kind: 'verifier',
    cwd: workDir,
    onFailure: 'continue',
    contract: {
      protectTests: false,
      checkEnv: 'inherit',
      fixOnFailureRounds: 0,
      checks: [
        {
          id: 'compile_and_audit',
          required: true,
          spec: {
            type: 'command',
            cmd: nodeBin,
            args: compileCheckArgs,
            timeoutMs: 60_000,
          },
        },
        {
          id: 'svg_exists',
          required: true,
          spec: { type: 'file', path: path.join(outDir, 'figure.svg'), exists: true },
        },
        {
          id: 'png_exists',
          required: true,
          spec: { type: 'file', path: previewPngPath, exists: true },
        },
      ],
    },
  });

  const afterHumanTarget = opts.skipVisualReview ? 'export_pdf' : 'cold_reader';

  // Route after geometry verification:
  // 1) If geometry failed and patch budget remains -> patch immediately (never park at human gate on broken compile)
  // 2) If --interactive is on and human_direction_gate has NOT yet run -> pause ONCE for human steering
  // 3) Otherwise -> proceed to visual review (or export_pdf if skipVisualReview)
  const geoRoutes: Array<{ when: Record<string, unknown>; to: string }> = [];
  if (opts.interactiveGate) {
    geoRoutes.push({
      when: {
        type: 'and',
        all: [
          { type: 'verified', node: 'verify_geometry' },
          { type: 'visits_lt', node: 'human_direction_gate', n: 1 },
        ],
      },
      to: 'human_direction_gate',
    });
  }
  geoRoutes.push(
    { when: { type: 'verified', node: 'verify_geometry' }, to: afterHumanTarget },
    { when: { type: 'visits_lt', node: 'patcher', n: maxRounds }, to: 'patcher' },
  );

  nodes.push({
    id: opts.skipVisualReview ? 'route_geometry' : 'route_after_geometry',
    kind: 'router',
    routes: geoRoutes,
    default: afterHumanTarget,
  });

  // Optional one-shot human direction gate + steering patcher (ONLY runs once after first clean compile)
  if (opts.interactiveGate) {
    nodes.push({
      id: 'human_direction_gate',
      kind: 'human_gate',
      prompt: `Initial FigureSpec compiled cleanly. Preview: ${previewPngPath}\nApprove to continue (add --comment "<steering feedback>" to adjust layout/palette/content before visual review).`,
      next: 'apply_human_steer',
    });
    nodes.push({
      id: 'apply_human_steer',
      kind: 'agent',
      engine: plannerEngine,
      ...(opts.plannerModel ? { model: opts.plannerModel } : {}),
      cwd: workDir,
      inputs: ['human_direction_gate'],
      sandboxMode: 'workspace-write',
      timeoutMs: 180_000,
      next: afterHumanTarget,
      prompt: buildHumanSteerPrompt({
        specPath,
        patchPath,
        outDir,
        cliCmd,
        target,
      }),
    });
  }

  if (!opts.skipVisualReview) {

    // 3a. Cross-family Cold Reader (fresh session, read-only, sees ONLY cold.png)
    nodes.push({
      id: 'cold_reader',
      kind: 'agent',
      engine: reviewerEngine,
      ...(opts.reviewerModel ? { model: opts.reviewerModel } : {}),
      cwd: workDir,
      sandboxMode: 'read-only',
      timeoutMs: 180_000,
      prompt: buildColdReaderPrompt({ coldPngPath, targetWidthMm }),
    });

    // 3b. Cross-family Harsh Visual Reviewer (fresh session, writes review.json)
    nodes.push({
      id: 'visual_reviewer',
      kind: 'agent',
      engine: reviewerEngine,
      ...(opts.reviewerModel ? { model: opts.reviewerModel } : {}),
      cwd: workDir,
      inputs: ['cold_reader'],
      sandboxMode: 'workspace-write',
      timeoutMs: 240_000,
      prompt: buildVisualReviewerPrompt({
        previewPngPath,
        grayPngPath,
        specPath,
        auditJsonPath,
        reviewOutPath: reviewJsonPath,
        caption: opts.caption,
        targetWidthMm,
        minFontPt: target.minFontPt,
      }),
    });

    // 4. Runtime Review Gate Verifier (snapshots round + checks review.json PASS + geometry hard pass)
    nodes.push({
      id: 'verify_review',
      kind: 'verifier',
      cwd: workDir,
      onFailure: 'continue',
      contract: {
        protectTests: false,
        checkEnv: 'inherit',
        fixOnFailureRounds: 0,
        checks: [
          {
            id: 'record_round_snapshot',
            required: false,
            spec: {
              type: 'command',
              cmd: nodeBin,
              args: [cliPath, 'snapshot', workDir],
              timeoutMs: 15_000,
            },
          },
          {
            id: 'review_verdict_pass',
            required: true,
            spec: {
              type: 'command',
              cmd: nodeBin,
              args: [cliPath, 'check-review', reviewJsonPath, '--audit', auditJsonPath],
              timeoutMs: 15_000,
            },
          },
        ],
      },
    });

    // 5. Loop router: PASS -> export_pdf; FAIL & rounds left -> patcher -> verify_geometry
    nodes.push({
      id: 'route_after_review',
      kind: 'router',
      routes: [
        { when: { type: 'verified', node: 'verify_review' }, to: 'export_pdf' },
        { when: { type: 'visits_lt', node: 'patcher', n: maxRounds }, to: 'patcher' },
      ],
      default: 'export_pdf',
    });
  }

  // 6. Spec Patcher (edits FigureSpec via typed patch ops, then loops back to verify_geometry)
  nodes.push({
    id: 'patcher',
    kind: 'agent',
    engine: plannerEngine,
    ...(opts.plannerModel ? { model: opts.plannerModel } : {}),
    cwd: workDir,
    inputs: opts.skipVisualReview ? ['verify_geometry'] : ['verify_geometry', 'cold_reader', 'visual_reviewer'],
    sandboxMode: 'workspace-write',
    onFailure: 'continue',
    timeoutMs: 240_000,
    next: 'verify_geometry',
    prompt: buildPatcherPrompt({
      specPath,
      auditJsonPath,
      reviewJsonPath,
      patchPath,
      outDir,
      cliCmd,
      target,
    }),
  });

  // 7. Final Vector Export Verifier (restores the best hard-passing round if a later patch regressed, exports the vector PDF + final strict audit)
  nodes.push({
    id: 'export_pdf',
    kind: 'verifier',
    cwd: workDir,
    contract: {
      protectTests: false,
      checkEnv: 'inherit',
      fixOnFailureRounds: 0,
      checks: [
        {
          id: 'restore_best_round',
          required: false,
          spec: {
            type: 'command',
            cmd: nodeBin,
            args: [cliPath, 'restore-best', workDir],
            timeoutMs: 15_000,
          },
        },
        {
          id: 'final_vector_export',
          required: true,
          spec: {
            type: 'command',
            cmd: nodeBin,
            args: [
              cliPath,
              'compile',
              specPath,
              '--out-dir',
              outDir,
              '--pdf',
              '--audit',
              '--strict',
              ...targetArgs,
              ...(opts.hybridAssets ? ['--resolve-assets'] : []),
            ],
            timeoutMs: 90_000,
          },
        },
        {
          id: 'pdf_exists',
          required: true,
          spec: { type: 'file', path: path.join(outDir, 'figure.pdf'), exists: true },
        },
      ],
    },
  });

  return {
    name: 'agent2figure',
    cwd: workDir,
    ...(opts.maxBudgetUsd ? { maxBudgetUsd: opts.maxBudgetUsd } : {}),
    maxNodeVisits: Math.max(20, (maxRounds + 2) * 6),
    nodes,
  };
}
