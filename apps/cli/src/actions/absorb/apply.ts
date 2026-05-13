import fs from 'fs-extra';
import path from 'path';
import tmp from 'tmp';
import chalk from 'chalk';
import { TContext } from '../../lib/context';
import { SCOPE } from '../../lib/engine/scope_spec';
import { ExitFailedError } from '../../lib/errors';
import { buildPatchFromHunks, THunk } from '../../lib/git/hunks';
import { runGitCommand } from '../../lib/git/runner';
import { restackBranches } from '../restack';
import { TAbsorbPlan } from './plan';

type THunksByBranch = Map<string, THunk[]>;

type TPartitionedPlan = {
  hunksByBranch: THunksByBranch;
  skipped: { hunkId: string; reason: string }[];
};

export type TApplyResult = {
  applied: { branch: string; hunkIds: string[] }[];
  skipped: { hunkId: string; reason: string }[];
  restackedBranches: string[];
};

export function applyAbsorbPlan(opts: {
  plan: TAbsorbPlan;
  hunks: THunk[];
  keepUnsure: boolean;
  context: TContext;
}): TApplyResult {
  const { plan, hunks, keepUnsure, context } = opts;
  const hunksById = new Map(hunks.map((h) => [h.id, h]));

  validatePlanMatchesWorktree(plan, hunks);
  if (!keepUnsure) failOnUnsure(plan);

  const { hunksByBranch, skipped } = partitionPlan(plan, hunksById);

  if (hunksByBranch.size === 0) {
    return { applied: [], skipped, restackedBranches: [] };
  }

  const order = sortByStackPosition(hunksByBranch, plan.stack);
  const toRestack = branchesToRestackAfterAbsorb(order[0], context);
  assertBranchesAreAvailableForAbsorb([...order, ...toRestack]);
  const tmpDir = tmp.dirSync({ unsafeCleanup: true });
  try {
    runGitCommand({
      args: ['reset', '--hard', 'HEAD'],
      onError: 'throw',
      resource: 'absorbResetHard',
    });

    const applied = applyHunksToBranches({
      order,
      hunksByBranch,
      tmpDir: tmpDir.name,
      context,
    });
    restackBranches(toRestack, context);

    context.engine.checkoutBranch(plan.currentBranch);
    reapplySkippedHunks({
      skipped,
      hunksById,
      tmpDir: tmpDir.name,
      context,
    });

    return { applied, skipped, restackedBranches: toRestack };
  } finally {
    cleanupTmpDir(tmpDir);
  }
}

function validatePlanMatchesWorktree(plan: TAbsorbPlan, hunks: THunk[]): void {
  const planIds = new Set(plan.hunks.map((h) => h.id));
  for (const hunk of hunks) {
    if (!planIds.has(hunk.id)) {
      throw new ExitFailedError(
        `Working tree contains hunk ${hunk.id} that is not in the supplied plan. ` +
          `Regenerate the plan or commit/stash the extra change.`
      );
    }
  }
}

function failOnUnsure(plan: TAbsorbPlan): void {
  const unsure = plan.hunks.filter((h) => h.target === 'unsure');
  if (unsure.length === 0) return;
  throw new ExitFailedError(
    [
      'Refusing to apply: the plan contains hunks marked "unsure".',
      ...unsure.map(
        (h) => `  - ${h.id} (candidates: ${h.candidates.join(', ') || 'none'})`
      ),
      'Either edit the plan to assign a branch / "skip" to each, or pass --keep-unsure to leave them in the working tree.',
    ].join('\n')
  );
}

function partitionPlan(
  plan: TAbsorbPlan,
  hunksById: Map<string, THunk>
): TPartitionedPlan {
  const hunksByBranch: THunksByBranch = new Map();
  const skipped: { hunkId: string; reason: string }[] = [];
  for (const entry of plan.hunks) {
    const hunk = hunksById.get(entry.id);
    if (!hunk) {
      throw new ExitFailedError(
        `Plan references hunk ${entry.id} which no longer exists in the working tree.`
      );
    }
    if (entry.target === 'skip' || entry.target === 'unsure') {
      skipped.push({ hunkId: entry.id, reason: entry.target });
      continue;
    }
    const existing = hunksByBranch.get(entry.target);
    if (existing) existing.push(hunk);
    else hunksByBranch.set(entry.target, [hunk]);
  }
  return { hunksByBranch, skipped };
}

function sortByStackPosition(
  hunksByBranch: THunksByBranch,
  stackOrder: string[]
): string[] {
  return [...hunksByBranch.keys()].sort(
    (a, b) => stackOrder.indexOf(a) - stackOrder.indexOf(b)
  );
}

function applyHunksToBranches(opts: {
  order: string[];
  hunksByBranch: THunksByBranch;
  tmpDir: string;
  context: TContext;
}): { branch: string; hunkIds: string[] }[] {
  const { order, hunksByBranch, tmpDir, context } = opts;
  const applied: { branch: string; hunkIds: string[] }[] = [];
  for (const branch of order) {
    const targetHunks = hunksByBranch.get(branch) ?? [];
    const patchPath = path.join(tmpDir, `${sanitize(branch)}.patch`);
    fs.writeFileSync(patchPath, buildPatchFromHunks(targetHunks));

    context.engine.checkoutBranch(branch);
    applyPatchOrThrow(patchPath, branch);

    runGitCommand({
      args: ['add', '-A'],
      onError: 'throw',
      resource: 'absorbStage',
    });
    context.engine.commit({ amend: true, noEdit: true });

    applied.push({ branch, hunkIds: targetHunks.map((h) => h.id) });
    context.splog.info(
      `Absorbed ${chalk.cyan(
        targetHunks.length.toString()
      )} hunk(s) into ${chalk.green(branch)}.`
    );
  }
  return applied;
}

function applyPatchOrThrow(patchPath: string, branch: string): void {
  try {
    runGitCommand({
      args: ['apply', '--3way', '--whitespace=nowarn', patchPath],
      onError: 'throw',
      resource: 'absorbApply',
    });
  } catch (e) {
    throw new ExitFailedError(
      `Failed to apply hunks to ${branch}. The working tree may have conflict markers. ` +
        `Original error:\n${(e as Error).message}`
    );
  }
}

function branchesToRestackAfterAbsorb(
  earliest: string,
  context: TContext
): string[] {
  return context.engine.getRelativeStack(earliest, SCOPE.UPSTACK_EXCLUSIVE);
}

function assertBranchesAreAvailableForAbsorb(branches: string[]): void {
  const currentWorktreePath = runGitCommand({
    args: ['rev-parse', '--show-toplevel'],
    onError: 'throw',
    resource: 'absorbCurrentWorktreePath',
  });
  const worktrees = parseWorktreeList(
    runGitCommand({
      args: ['worktree', 'list', '--porcelain'],
      onError: 'throw',
      resource: 'absorbWorktreeList',
    })
  );
  const requiredBranches = new Set(branches);
  const blocked = worktrees.filter(
    ({ path: worktreePath, branch }) =>
      worktreePath !== currentWorktreePath &&
      branch !== undefined &&
      requiredBranches.has(branch)
  );

  if (blocked.length === 0) return;

  throw new ExitFailedError(
    [
      'Refusing to apply: absorb needs to rewrite branch(es) checked out in another worktree.',
      ...blocked.map(
        ({ path: worktreePath, branch }) =>
          `  - ${branch} is checked out at ${worktreePath}`
      ),
      'Switch or remove those worktrees, then rerun gt absorb. Your working tree changes were left untouched.',
    ].join('\n')
  );
}

function parseWorktreeList(output: string): {
  path: string;
  branch: string | undefined;
}[] {
  const worktrees: { path: string; branch: string | undefined }[] = [];
  let currentPath: string | undefined;
  let currentBranch: string | undefined;

  for (const line of `${output}\n`.split('\n')) {
    if (line.length === 0) {
      if (currentPath) {
        worktrees.push({ path: currentPath, branch: currentBranch });
      }
      currentPath = undefined;
      currentBranch = undefined;
      continue;
    }

    if (line.startsWith('worktree ')) {
      currentPath = line.slice('worktree '.length);
      continue;
    }

    if (line.startsWith('branch refs/heads/')) {
      currentBranch = line.slice('branch refs/heads/'.length);
    }
  }

  return worktrees;
}

function reapplySkippedHunks(opts: {
  skipped: { hunkId: string; reason: string }[];
  hunksById: Map<string, THunk>;
  tmpDir: string;
  context: TContext;
}): void {
  const { skipped, hunksById, tmpDir, context } = opts;
  const skippedHunks = skipped
    .map((s) => hunksById.get(s.hunkId))
    .filter((h): h is THunk => Boolean(h));
  if (skippedHunks.length === 0) return;
  const patchPath = path.join(tmpDir, 'skipped.patch');
  fs.writeFileSync(patchPath, buildPatchFromHunks(skippedHunks));
  try {
    runGitCommand({
      args: ['apply', '--3way', '--whitespace=nowarn', patchPath],
      onError: 'throw',
      resource: 'absorbReapplySkipped',
    });
  } catch {
    context.splog.warn(
      `Could not reapply ${skippedHunks.length} skipped hunk(s) cleanly. ` +
        `Saved patch at ${patchPath}. Apply manually with: git apply --3way ${patchPath}`
    );
  }
}

function cleanupTmpDir(tmpDir: tmp.DirResult): void {
  if (process.env.DEBUG) return;
  try {
    tmpDir.removeCallback();
  } catch {
    // ignore
  }
}

function sanitize(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_');
}
