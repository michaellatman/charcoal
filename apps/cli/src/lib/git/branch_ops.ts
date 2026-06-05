import { runGitCommand } from './runner';

export function getCurrentBranchName(): string | undefined {
  const branchName = runGitCommand({
    args: [`branch`, `--show-current`],
    onError: 'ignore',
    resource: 'getCurrentBranchName',
  });

  return branchName.length > 0 ? branchName : undefined;
}

export function getWorktreePathForBranch(
  branchName: string
): string | undefined {
  const records = runGitCommand({
    args: [`worktree`, `list`, `--porcelain`, `-z`],
    options: { noTrim: true },
    onError: 'throw',
    resource: 'getWorktreePathForBranch',
  }).split('\0\0');

  for (const record of records) {
    const fields = record.split('\0');
    if (fields.includes(`branch refs/heads/${branchName}`)) {
      return fields
        .find((field) => field.startsWith('worktree '))
        ?.slice('worktree '.length);
    }
  }

  return undefined;
}

export function moveBranch(newName: string): void {
  runGitCommand({
    args: [`branch`, `-m`, newName],
    options: { stdio: 'pipe' },
    onError: 'throw',
    resource: 'moveBranch',
  });
}

export function deleteBranch(branchName: string): void {
  runGitCommand({
    args: [`branch`, `-D`, branchName],
    options: { stdio: 'pipe' },
    onError: 'throw',
    resource: 'deleteBranch',
  });
}

export function switchBranch(
  branch: string,
  opts?: { new?: boolean; detach?: boolean; force?: boolean }
): void {
  runGitCommand({
    args: [
      `switch`,
      ...(opts?.detach ? ['-d'] : []),
      ...(opts?.force ? ['-f'] : []),
      ...(opts?.new ? ['-c'] : []),
      branch,
    ],
    options: { stdio: 'pipe' },
    onError: 'throw',
    resource: 'switchBranch',
  });
}

export function forceCheckoutNewBranch(branchName: string, sha: string): void {
  runGitCommand({
    args: [`switch`, `-C`, branchName, sha],
    options: { stdio: 'pipe' },
    onError: 'throw',
    resource: 'forceCheckoutNewBranch',
  });
}

export function forceCreateBranch(branchName: string, sha: string): void {
  runGitCommand({
    args: [`branch`, `-f`, branchName, sha],
    options: { stdio: 'pipe' },
    onError: 'throw',
    resource: 'forceCreateBranch',
  });
}
