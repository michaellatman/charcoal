import fs from 'fs-extra';
import chalk from 'chalk';
import { TContext } from '../../lib/context';
import {
  BlockedDuringRebaseError,
  ExitFailedError,
  PreconditionsFailedError,
} from '../../lib/errors';
import { getWorktreeDiff, parseUnifiedDiff, THunk } from '../../lib/git/hunks';
import { applyAbsorbPlan } from './apply';
import {
  hunkToPlanEntry,
  TAbsorbPlan,
  TPlanTarget,
  validatePlanShape,
} from './plan';
import { buildStackInfo, routeAllHunks, TStackBranch } from './route';

export type TAbsorbOptions = {
  apply: boolean;
  planPath?: string;
  outPath?: string;
  keepUnsure: boolean;
  json: boolean;
};

export async function absorbAction(
  opts: TAbsorbOptions,
  context: TContext
): Promise<void> {
  if (context.engine.rebaseInProgress()) {
    throw new BlockedDuringRebaseError();
  }

  const currentBranch = context.engine.currentBranchPrecondition;
  if (context.engine.isTrunk(currentBranch)) {
    throw new PreconditionsFailedError(
      `Cannot run absorb from trunk (${currentBranch}). Check out a branch in your stack first.`
    );
  }

  const diff = getWorktreeDiff();
  const parsed = parseUnifiedDiff(diff);
  const hunks = parsed.hunks;

  if (hunks.length === 0 && parsed.binaryFiles.length === 0) {
    if (opts.planPath && opts.apply) {
      throw new PreconditionsFailedError(
        'Working tree has no pending changes to absorb. Plan refers to hunks that no longer exist.'
      );
    }
    context.splog.info('No working-tree changes to absorb.');
    if (opts.json || !opts.apply) {
      const empty = emptyPlan(currentBranch, context);
      emitPlan(empty, opts, context);
    }
    return;
  }

  const stack = buildStackInfo(context);
  const stackNames = stack.map((s) => s.name);

  let plan: TAbsorbPlan;
  if (opts.planPath) {
    plan = loadPlanFromFile(opts.planPath);
    validateTargetsAgainstStack(plan, stackNames);
  } else {
    plan = buildAutoPlan({
      hunks,
      binaryFiles: parsed.binaryFiles,
      stack,
      currentBranch,
      context,
    });
  }

  if (!opts.apply) {
    emitPlan(plan, opts, context);
    return;
  }

  const result = applyAbsorbPlan({
    plan,
    hunks,
    keepUnsure: opts.keepUnsure,
    context,
  });
  if (opts.json) {
    process.stdout.write(
      JSON.stringify(
        {
          applied: result.applied,
          skipped: result.skipped,
          restackedBranches: result.restackedBranches,
        },
        null,
        2
      ) + '\n'
    );
  } else {
    context.splog.info(
      chalk.green(
        `Absorb complete: ${result.applied.length} branch(es) amended, ${result.skipped.length} hunk(s) kept in working tree, ${result.restackedBranches.length} branch(es) restacked.`
      )
    );
  }
}

function buildAutoPlan(opts: {
  hunks: THunk[];
  binaryFiles: string[];
  stack: TStackBranch[];
  currentBranch: string;
  context: TContext;
}): TAbsorbPlan {
  const { hunks, binaryFiles, stack, currentBranch, context } = opts;
  const routing = routeAllHunks(hunks, stack, currentBranch);
  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    currentBranch,
    trunk: context.engine.trunk,
    stack: stack.map((s) => s.name),
    hunks: hunks.map((h) =>
      hunkToPlanEntry(
        h,
        routing.get(h.id) ?? {
          target: 'unsure',
          candidates: [],
          reason: 'no routing computed',
        }
      )
    ),
    binaryFiles,
    notes: notesForPlan(stack),
  };
}

function emptyPlan(currentBranch: string, context: TContext): TAbsorbPlan {
  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    currentBranch,
    trunk: context.engine.trunk,
    stack: [],
    hunks: [],
    binaryFiles: [],
    notes: [],
  };
}

function loadPlanFromFile(planPath: string): TAbsorbPlan {
  if (!fs.existsSync(planPath)) {
    throw new ExitFailedError(`Plan file not found: ${planPath}`);
  }
  const raw = fs.readFileSync(planPath, 'utf-8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new ExitFailedError(
      `Plan file is not valid JSON: ${(e as Error).message}`
    );
  }
  return validatePlanShape(parsed);
}

function validateTargetsAgainstStack(
  plan: TAbsorbPlan,
  stackNames: string[]
): void {
  const validTargets = new Set<TPlanTarget>([
    ...(stackNames as TPlanTarget[]),
    'skip',
    'unsure',
  ]);
  for (const h of plan.hunks) {
    if (!validTargets.has(h.target)) {
      throw new ExitFailedError(
        `Hunk ${h.id} has target "${h.target}", which is not in the stack and is not "skip"/"unsure". ` +
          `Stack: [${stackNames.join(', ')}]`
      );
    }
  }
}

function notesForPlan(stack: TStackBranch[]): string[] {
  const notes: string[] = [];
  const ancestors = stack
    .filter((s) => s.isAncestor && !s.isCurrent && !s.isTrunk)
    .map((s) => s.name);
  const descendants = stack.filter((s) => s.isDescendant).map((s) => s.name);
  notes.push(
    `Ancestor branches (downstack): ${
      ancestors.length ? ancestors.join(', ') : '(none)'
    }`
  );
  notes.push(
    `Descendant branches (upstack): ${
      descendants.length ? descendants.join(', ') : '(none)'
    }`
  );
  notes.push(
    'Edit any hunk\'s "target" to one of the stack branches, "skip", or leave "unsure"; then re-run with --plan <file> --apply.'
  );
  return notes;
}

function emitPlan(
  plan: TAbsorbPlan,
  opts: TAbsorbOptions,
  context: TContext
): void {
  const text = JSON.stringify(plan, null, 2) + '\n';
  if (opts.outPath) {
    fs.writeFileSync(opts.outPath, text);
    context.splog.info(`Wrote plan to ${opts.outPath}`);
  } else {
    process.stdout.write(text);
  }
}
