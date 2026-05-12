import { runGitCommand } from './runner';

export type TBlameLine = {
  sha: string;
  lineNumber: number;
};

export function blameRange(opts: {
  ref: string;
  file: string;
  startLine: number;
  numLines: number;
}): TBlameLine[] {
  if (opts.numLines <= 0) return [];
  const endLine = opts.startLine + opts.numLines - 1;
  const out = runGitCommand({
    args: [
      'blame',
      '--porcelain',
      '-L',
      `${opts.startLine},${endLine}`,
      opts.ref,
      '--',
      opts.file,
    ],
    onError: 'ignore',
    resource: 'absorbBlame',
  });
  if (!out) return [];
  const lines: TBlameLine[] = [];
  const allLines = out.split('\n');
  for (const line of allLines) {
    // Each blame chunk starts with "<sha> <origLine> <finalLine> [<count>]"
    const m = line.match(/^([0-9a-f]{40}) \d+ (\d+)(?: \d+)?$/);
    if (m) {
      lines.push({ sha: m[1], lineNumber: Number(m[2]) });
    }
  }
  return lines;
}

export function getCommitsInRange(fromRev: string, toRev: string): string[] {
  if (!fromRev || !toRev || fromRev === toRev) return [];
  const out = runGitCommand({
    args: ['log', '--format=%H', `${fromRev}..${toRev}`],
    onError: 'ignore',
    resource: 'absorbLog',
  });
  if (!out) return [];
  return out.split('\n').filter((l) => l.length > 0);
}

// Returns the list of (sha, file) entries describing files touched by each
// commit in the given range. Used to find which branches' commits touched
// the file we're absorbing into.
export function commitsTouchingFile(
  fromRev: string,
  toRev: string,
  file: string
): string[] {
  if (!fromRev || !toRev || fromRev === toRev) return [];
  const out = runGitCommand({
    args: ['log', '--format=%H', `${fromRev}..${toRev}`, '--', file],
    onError: 'ignore',
    resource: 'absorbLogFile',
  });
  if (!out) return [];
  return out.split('\n').filter((l) => l.length > 0);
}
