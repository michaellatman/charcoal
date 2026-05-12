import { THunk } from '../../lib/git/hunks';

export type TPlanTarget = string | 'skip' | 'unsure';

export type TPlanHunk = {
  id: string;
  file: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  isNewFile: boolean;
  isDeletedFile: boolean;
  isBinary: boolean;
  isRename: boolean;
  target: TPlanTarget;
  candidates: string[];
  reason: string;
  preview: string;
};

export type TAbsorbPlan = {
  version: 1;
  generatedAt: string;
  currentBranch: string;
  trunk: string;
  stack: string[];
  hunks: TPlanHunk[];
  binaryFiles: string[];
  notes: string[];
};

export function hunkToPlanEntry(
  hunk: THunk,
  routing: { target: TPlanTarget; candidates: string[]; reason: string }
): TPlanHunk {
  const preview = `${hunk.header}\n${truncateBody(hunk.body)}`;
  return {
    id: hunk.id,
    file: hunk.file,
    oldStart: hunk.oldStart,
    oldLines: hunk.oldLines,
    newStart: hunk.newStart,
    newLines: hunk.newLines,
    isNewFile: hunk.isNewFile,
    isDeletedFile: hunk.isDeletedFile,
    isBinary: hunk.isBinary,
    isRename: hunk.isRename,
    target: routing.target,
    candidates: routing.candidates,
    reason: routing.reason,
    preview,
  };
}

function truncateBody(body: string): string {
  const max = 40;
  const lines = body.split('\n');
  if (lines.length <= max) return body;
  return [
    ...lines.slice(0, max),
    `... (${lines.length - max} more lines)`,
  ].join('\n');
}

export function validatePlanShape(value: unknown): TAbsorbPlan {
  if (typeof value !== 'object' || value === null) {
    throw new Error('Plan must be a JSON object.');
  }
  const obj = value as Record<string, unknown>;
  if (obj.version !== 1) {
    throw new Error(`Unsupported plan version: ${String(obj.version)}`);
  }
  if (!Array.isArray(obj.hunks)) {
    throw new Error('Plan must contain a "hunks" array.');
  }
  for (const h of obj.hunks) {
    if (typeof h !== 'object' || h === null) {
      throw new Error('Each hunk must be an object.');
    }
    const hunk = h as Record<string, unknown>;
    if (typeof hunk.id !== 'string') {
      throw new Error('Each hunk needs a string id.');
    }
    if (typeof hunk.target !== 'string') {
      throw new Error(`Hunk ${hunk.id} is missing a target.`);
    }
  }
  return value as TAbsorbPlan;
}
