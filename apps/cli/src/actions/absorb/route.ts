import { TContext } from '../../lib/context';
import {
  blameRange,
  commitsTouchingFile,
  getCommitsInRange,
} from '../../lib/git/blame';
import { THunk } from '../../lib/git/hunks';
import { TPlanTarget } from './plan';

export type TStackBranch = {
  name: string;
  parent: string | undefined; // undefined for trunk
  parentRevision: string | undefined;
  branchRevision: string;
  isTrunk: boolean;
  isAncestor: boolean; // strictly between trunk and current (inclusive of current)
  isCurrent: boolean;
  isDescendant: boolean;
};

export type THunkRouting = {
  target: TPlanTarget;
  candidates: string[];
  reason: string;
};

// Build a map from commit SHA -> branch name for all commits owned by branches
// in the stack (i.e. between each branch's parent and tip).
function buildShaToBranch(stack: TStackBranch[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const b of stack) {
    if (b.isTrunk) continue;
    if (!b.parentRevision) continue;
    const shas = getCommitsInRange(b.parentRevision, b.branchRevision);
    for (const sha of shas) {
      if (!map.has(sha)) map.set(sha, b.name);
    }
  }
  return map;
}

export type TRouteContext = {
  hunk: THunk;
  stack: TStackBranch[];
  shaToBranch: Map<string, string>;
  currentBranch: string;
};

export function routeHunk(rc: TRouteContext): THunkRouting {
  const { hunk, stack, shaToBranch, currentBranch } = rc;
  // Binary, rename, deleted-file: punt.
  if (hunk.isBinary) {
    return {
      target: 'unsure',
      candidates: [],
      reason: 'binary file changes are not auto-routable',
    };
  }
  if (hunk.isRename) {
    return {
      target: 'unsure',
      candidates: [],
      reason: 'rename detected; needs explicit routing',
    };
  }
  if (hunk.isNewFile) {
    // No history to blame. File-touch heuristic is the only signal.
    return routeByFileTouch({ hunk, stack, currentBranch, kind: 'new file' });
  }
  if (hunk.isDeletedFile) {
    return routeByFileTouch({
      hunk,
      stack,
      currentBranch,
      kind: 'deleted file',
    });
  }

  // Primary signal: blame the OLD lines being changed by this hunk on HEAD
  // (current branch's view). We blame only the actually-modified ("-" lines)
  // or, if the hunk is pure-add, the immediately surrounding context lines.
  const targetLines = pickLinesToBlame(hunk);
  const blameBranchVotes = new Map<string, number>();
  for (const lineNo of targetLines) {
    const blame = blameRange({
      ref: currentBranch,
      file: hunk.oldFile,
      startLine: lineNo,
      numLines: 1,
    });
    for (const bl of blame) {
      const branch = shaToBranch.get(bl.sha);
      if (branch) {
        blameBranchVotes.set(branch, (blameBranchVotes.get(branch) ?? 0) + 1);
      }
    }
  }

  // Also find descendants that touch this file in commits owned by them.
  const descendantCandidates: string[] = [];
  for (const b of stack) {
    if (!b.isDescendant) continue;
    if (!b.parentRevision) continue;
    const touched = commitsTouchingFile(
      b.parentRevision,
      b.branchRevision,
      hunk.oldFile
    );
    if (touched.length > 0) descendantCandidates.push(b.name);
  }

  // Decision:
  // 1. If blame is unanimous on a single ancestor branch and there's no
  //    descendant candidate touching the same file, route to that ancestor.
  // 2. If exactly one descendant touches the file and blame doesn't point to
  //    a competing ancestor in the stack, route to the descendant.
  // 3. Otherwise unsure.
  const ancestorVotes = [...blameBranchVotes.entries()];
  ancestorVotes.sort((a, b) => b[1] - a[1]);

  const uniqueAncestorVote =
    ancestorVotes.length === 1 ? ancestorVotes[0][0] : undefined;

  if (uniqueAncestorVote && descendantCandidates.length === 0) {
    return {
      target: uniqueAncestorVote,
      candidates: [uniqueAncestorVote],
      reason: `blame on ${hunk.oldFile}:${hunk.oldStart}-${
        hunk.oldStart + hunk.oldLines - 1
      } points uniformly to ${uniqueAncestorVote}`,
    };
  }

  if (descendantCandidates.length === 1 && ancestorVotes.length === 0) {
    return {
      target: descendantCandidates[0],
      candidates: descendantCandidates,
      reason: `descendant ${descendantCandidates[0]} is the only stack branch that touches ${hunk.oldFile}`,
    };
  }

  const candidates = Array.from(
    new Set([...ancestorVotes.map(([b]) => b), ...descendantCandidates])
  );

  if (candidates.length === 0) {
    return {
      target: 'unsure',
      candidates: [],
      reason: `no stack branch's commits touch ${hunk.oldFile} near lines ${
        hunk.oldStart
      }-${hunk.oldStart + hunk.oldLines - 1}`,
    };
  }

  return {
    target: 'unsure',
    candidates,
    reason: `multiple stack branches are candidates for ${
      hunk.oldFile
    }: ${candidates.join(', ')}`,
  };
}

function pickLinesToBlame(hunk: THunk): number[] {
  const removed: number[] = [];
  const contextNearChange: number[] = [];
  let oldLine = hunk.oldStart;
  let pendingContext: number[] = [];
  let seenAddRemove = false;
  for (const bodyLine of hunk.body.split('\n')) {
    if (bodyLine.length === 0) continue;
    const marker = bodyLine[0];
    if (marker === '-') {
      removed.push(oldLine);
      seenAddRemove = true;
      // Capture the last context line before this change.
      if (pendingContext.length > 0) {
        contextNearChange.push(pendingContext[pendingContext.length - 1]);
      }
      pendingContext = [];
      oldLine++;
    } else if (marker === '+') {
      seenAddRemove = true;
      // Capture the last context line before this insertion.
      if (
        pendingContext.length > 0 &&
        !contextNearChange.includes(pendingContext[pendingContext.length - 1])
      ) {
        contextNearChange.push(pendingContext[pendingContext.length - 1]);
      }
    } else if (marker === ' ') {
      pendingContext.push(oldLine);
      // The first context line after a change also matters.
      if (seenAddRemove && !contextNearChange.includes(oldLine)) {
        contextNearChange.push(oldLine);
        seenAddRemove = false;
      }
      oldLine++;
    } else if (marker === '\\') {
      // "\ No newline at end of file" — skip
    } else {
      oldLine++;
    }
  }
  if (removed.length > 0) return removed;
  return contextNearChange;
}

function routeByFileTouch(opts: {
  hunk: THunk;
  stack: TStackBranch[];
  currentBranch: string;
  kind: string;
}): THunkRouting {
  const { hunk, stack, kind } = opts;
  const candidates: string[] = [];
  for (const b of stack) {
    if (b.isTrunk) continue;
    if (!b.parentRevision) continue;
    const touched = commitsTouchingFile(
      b.parentRevision,
      b.branchRevision,
      hunk.file
    );
    if (touched.length > 0) candidates.push(b.name);
  }
  if (candidates.length === 1) {
    return {
      target: candidates[0],
      candidates,
      reason: `${kind}: ${candidates[0]} is the only stack branch touching ${hunk.file}`,
    };
  }
  if (candidates.length === 0) {
    return {
      target: 'unsure',
      candidates: [],
      reason: `${kind}: no stack branch touches ${hunk.file}`,
    };
  }
  return {
    target: 'unsure',
    candidates,
    reason: `${kind}: multiple candidates touch ${hunk.file}: ${candidates.join(
      ', '
    )}`,
  };
}

export function buildStackInfo(context: TContext): TStackBranch[] {
  const currentBranch = context.engine.currentBranchPrecondition;
  const ancestors = context.engine.getRelativeStack(currentBranch, {
    recursiveParents: true,
    currentBranch: false,
    recursiveChildren: false,
  });
  const descendants = context.engine.getRelativeStack(currentBranch, {
    recursiveParents: false,
    currentBranch: false,
    recursiveChildren: true,
  });
  const allNames = [...ancestors, currentBranch, ...descendants];
  const trunkName = context.engine.trunk;
  const stack: TStackBranch[] = [];
  if (trunkName && !allNames.includes(trunkName)) {
    stack.push({
      name: trunkName,
      parent: undefined,
      parentRevision: undefined,
      branchRevision: context.engine.getRevision(trunkName),
      isTrunk: true,
      isAncestor: true,
      isCurrent: false,
      isDescendant: false,
    });
  }
  for (const name of allNames) {
    const isCurrent = name === currentBranch;
    const isAncestor = ancestors.includes(name) || isCurrent;
    const isDescendant = descendants.includes(name);
    const isTrunk = context.engine.isTrunk(name);
    const parent = context.engine.getParent(name);
    const parentRevision = parent
      ? context.engine.getRevision(parent)
      : undefined;
    stack.push({
      name,
      parent,
      parentRevision,
      branchRevision: context.engine.getRevision(name),
      isTrunk,
      isAncestor,
      isCurrent,
      isDescendant,
    });
  }
  return stack;
}

export function routeAllHunks(
  hunks: THunk[],
  stack: TStackBranch[],
  currentBranch: string
): Map<string, THunkRouting> {
  const shaToBranch = buildShaToBranch(stack);
  const routing = new Map<string, THunkRouting>();
  for (const hunk of hunks) {
    routing.set(
      hunk.id,
      routeHunk({ hunk, stack, shaToBranch, currentBranch })
    );
  }
  return routing;
}
