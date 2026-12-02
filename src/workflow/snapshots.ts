import fs from 'node:fs';
import path from 'node:path';

export interface RoundRecord {
  round: number;
  timestamp: string;
  passedHard: boolean;
  meanStructuralError: number;
  minEffectiveFontPt: number | null;
  reviewDecision?: 'PASS' | 'FAIL';
  overallScore?: number;
  axes?: Record<string, number>;
  compositeRank: number;
  dir: string;
}

export interface RunReport {
  updatedAt: string;
  totalRounds: number;
  bestRound: number | null;
  bestScore: number | null;
  rolledBack: boolean;
  rounds: RoundRecord[];
}

function readJsonSafe<T>(p: string): T | null {
  try {
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, 'utf-8')) as T;
  } catch {
    return null;
  }
}

function copyIfExists(src: string, dst: string): void {
  if (fs.existsSync(src)) {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
}

function assertRunDir(absDir: string): void {
  if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory()) {
    throw new Error(`Run directory not found: ${absDir}`);
  }
}

function loadHistory(workDir: string): RoundRecord[] {
  const report = readJsonSafe<RunReport>(path.join(workDir, 'run-report.json'));
  return report?.rounds ?? [];
}

function writeReport(workDir: string, rounds: RoundRecord[], rolledBack = false): RunReport {
  const passing = rounds.filter((r) => r.passedHard);
  const pool = passing.length > 0 ? passing : rounds;
  let best: RoundRecord | null = null;
  for (const r of pool) {
    if (!best || r.compositeRank > best.compositeRank) {
      best = r;
    }
  }
  const report: RunReport = {
    updatedAt: new Date().toISOString(),
    totalRounds: rounds.length,
    bestRound: best ? best.round : null,
    bestScore: best ? (best.overallScore ?? best.compositeRank) : null,
    rolledBack,
    rounds,
  };
  fs.writeFileSync(path.join(workDir, 'run-report.json'), JSON.stringify(report, null, 2), 'utf-8');
  return report;
}

/**
 * Snapshots the current round's spec, compiled outputs, structural audit, and visual review
 * into `<workDir>/rounds/round_<k>/` and updates `run-report.json` with best-so-far tracking.
 */
export function recordRoundSnapshot(workDir: string): { record: RoundRecord; report: RunReport } {
  const absDir = path.resolve(workDir);
  assertRunDir(absDir);
  const history = loadHistory(absDir);
  const roundNum = history.length + 1;
  const roundDir = path.join(absDir, 'rounds', `round_${roundNum}`);
  fs.mkdirSync(roundDir, { recursive: true });

  const outDir = path.join(absDir, 'out');
  copyIfExists(path.join(absDir, 'spec.json'), path.join(roundDir, 'spec.json'));
  copyIfExists(path.join(absDir, 'patch.json'), path.join(roundDir, 'patch.json'));
  copyIfExists(path.join(absDir, 'review.json'), path.join(roundDir, 'review.json'));
  copyIfExists(path.join(outDir, 'figure.svg'), path.join(roundDir, 'figure.svg'));
  copyIfExists(path.join(outDir, 'figure.png'), path.join(roundDir, 'figure.png'));
  copyIfExists(path.join(outDir, 'audit.json'), path.join(roundDir, 'audit.json'));

  const audit = readJsonSafe<{
    passedHard?: boolean;
    metrics?: { meanStructuralError?: number; minEffectiveFontPt?: number | null };
  }>(path.join(outDir, 'audit.json'));

  const review = readJsonSafe<{
    decision?: 'PASS' | 'FAIL';
    overallScore?: number;
    axes?: Record<string, number>;
  }>(path.join(absDir, 'review.json'));

  const passedHard = Boolean(audit?.passedHard);
  const meanErr = audit?.metrics?.meanStructuralError ?? 1;
  const minFont = audit?.metrics?.minEffectiveFontPt ?? null;
  const reviewScore = typeof review?.overallScore === 'number' ? review.overallScore : undefined;

  // Composite rank: hard-passing rounds always outrank failing ones; review overallScore dominates,
  // with structural cleanliness as tie-breaker.
  const baseScore = reviewScore ?? Math.max(0, 80 - meanErr * 100);
  const compositeRank = (passedHard ? 1000 : 0) + baseScore - meanErr * 5;

  const record: RoundRecord = {
    round: roundNum,
    timestamp: new Date().toISOString(),
    passedHard,
    meanStructuralError: meanErr,
    minEffectiveFontPt: minFont,
    reviewDecision: review?.decision,
    overallScore: reviewScore,
    axes: review?.axes,
    compositeRank: Math.round(compositeRank * 100) / 100,
    dir: roundDir,
  };

  const updated = [...history, record];
  const report = writeReport(absDir, updated, false);
  return { record, report };
}

/**
 * Restores the highest-ranked hard-passing round's `spec.json` if a later patch regressed.
 * Guarantees monotonic quality across refinement iterations.
 */
export function restoreBestSpec(workDir: string): {
  restored: boolean;
  bestRound: number | null;
  report: RunReport | null;
} {
  const absDir = path.resolve(workDir);
  assertRunDir(absDir);
  const history = loadHistory(absDir);
  if (history.length === 0) {
    return { restored: false, bestRound: null, report: null };
  }

  const latest = history[history.length - 1];
  const passing = history.filter((r) => r.passedHard);
  const pool = passing.length > 0 ? passing : history;
  let best = pool[0];
  for (const r of pool) {
    if (r.compositeRank > best.compositeRank) best = r;
  }

  const rolledBack = best.round !== latest.round;
  if (rolledBack) {
    const bestSpec = path.join(best.dir, 'spec.json');
    if (fs.existsSync(bestSpec)) {
      fs.copyFileSync(bestSpec, path.join(absDir, 'spec.json'));
    }
  }

  const report = writeReport(absDir, history, rolledBack);
  return { restored: rolledBack, bestRound: best.round, report };
}
