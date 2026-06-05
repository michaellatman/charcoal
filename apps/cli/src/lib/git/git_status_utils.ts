import { runGitCommand } from './runner';

function doChangesExist(args: string[], cwd?: string): boolean {
  return (
    runGitCommand({
      args,
      options: cwd ? { cwd } : undefined,
      onError: 'throw',
      resource: 'doChangesExist',
    }).length > 0
  );
}

export function unstagedChanges(): boolean {
  return doChangesExist([`ls-files`, `--others`, `--exclude-standard`]); // untracked changes only
}

export function trackedUncommittedChanges(cwd?: string): boolean {
  return doChangesExist([`status`, `-uno`, `--porcelain=v1`], cwd); // staged but uncommitted changes only
}
