import { expect } from 'chai';
import fs from 'fs-extra';
import path from 'path';
import { spawnSync } from 'child_process';
import { BasicScene } from '../lib/scenes/basic_scene';
import { configureTest } from '../lib/utils/configure_test';

type TPlan = {
  version: 1;
  currentBranch: string;
  trunk: string;
  stack: string[];
  hunks: {
    id: string;
    file: string;
    oldStart: number;
    oldLines: number;
    target: string;
    candidates: string[];
    reason: string;
    preview: string;
    isBinary?: boolean;
    isNewFile?: boolean;
    isDeletedFile?: boolean;
    isRename?: boolean;
  }[];
  binaryFiles: string[];
  notes: string[];
};

function writeFileLines(
  scene: BasicScene,
  file: string,
  lines: string[]
): void {
  fs.writeFileSync(path.join(scene.repo.dir, file), lines.join('\n') + '\n');
}

function readFileLines(scene: BasicScene, file: string): string[] {
  return fs
    .readFileSync(path.join(scene.repo.dir, file), 'utf-8')
    .split('\n')
    .filter((_, i, arr) => i < arr.length - 1 || arr[i].length > 0);
}

function modifyLine(opts: {
  scene: BasicScene;
  file: string;
  lineIdx: number;
  newValue: string;
}): void {
  const lines = readFileLines(opts.scene, opts.file);
  lines[opts.lineIdx] = opts.newValue;
  writeFileLines(opts.scene, opts.file, lines);
}

function absorbDryRun(scene: BasicScene): TPlan {
  const out = scene.repo.runCliCommandAndGetOutput(['absorb', '-q']);
  const start = out.indexOf('{');
  if (start === -1) {
    throw new Error(`No JSON in absorb output:\n${out}`);
  }
  return JSON.parse(out.slice(start)) as TPlan;
}

function runAbsorb(
  scene: BasicScene,
  args: string[]
): { status: number; stdout: string; stderr: string } {
  // From compiled location dist/test/commands, the CLI entry is at
  // ../../src/index.js (i.e. dist/src/index.js).
  const result = spawnSync(
    process.argv[0],
    [
      path.join(__dirname, `..`, `..`, `src`, `index.js`),
      'absorb',
      '-q',
      ...args,
    ],
    {
      encoding: 'utf-8',
      cwd: scene.repo.dir,
      env: {
        ...process.env,
        GRAPHITE_USER_CONFIG_PATH: scene.repo.userConfigPath,
        GRAPHITE_DISABLE_TELEMETRY: '1',
        GRAPHITE_DISABLE_UPGRADE_PROMPT: '1',
      },
    }
  );
  return {
    status: result.status ?? 0,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

function shaOf(scene: BasicScene, ref: string): string {
  return scene.repo.runGitCommandAndGetOutput(['rev-parse', ref]);
}

// 21-line file: a owns lines 1-7, b owns 8-14, c owns 15-21.
function aBlock(): string[] {
  return Array.from({ length: 7 }, (_, i) => `line${i + 1}-a`);
}
function bBlock(): string[] {
  return Array.from({ length: 7 }, (_, i) => `line${i + 8}-b`);
}
function cBlock(): string[] {
  return Array.from({ length: 7 }, (_, i) => `line${i + 15}-c`);
}

function buildStackABC(scene: BasicScene): void {
  writeFileLines(scene, 'app.txt', aBlock());
  scene.repo.runGitCommand(['add', '.']);
  scene.repo.runCliCommand(['branch', 'create', 'a', '-m', 'a-commit']);

  writeFileLines(scene, 'app.txt', [...aBlock(), ...bBlock()]);
  scene.repo.runGitCommand(['add', '.']);
  scene.repo.runCliCommand(['branch', 'create', 'b', '-m', 'b-commit']);

  writeFileLines(scene, 'app.txt', [...aBlock(), ...bBlock(), ...cBlock()]);
  scene.repo.runGitCommand(['add', '.']);
  scene.repo.runCliCommand(['branch', 'create', 'c', '-m', 'c-commit']);
}

// -- routing tests ---------------------------------------------------------

function testEmptyChanges(scene: BasicScene): void {
  scene.repo.runCliCommand(['branch', 'create', 'feat', '-m', 'feat']);
  const result = runAbsorb(scene, []);
  expect(result.status).to.equal(0);
}

function testRouteToAncestor(scene: BasicScene): void {
  buildStackABC(scene);
  modifyLine({ scene, file: 'app.txt', lineIdx: 2, newValue: 'line3-a-mod' });
  const plan = absorbDryRun(scene);
  expect(plan.currentBranch).to.equal('c');
  expect(plan.stack).to.include.members(['a', 'b', 'c']);
  expect(plan.hunks).to.have.lengthOf(1);
  expect(plan.hunks[0].target).to.equal('a');
  expect(plan.hunks[0].candidates).to.deep.equal(['a']);
}

function testRouteToMidStack(scene: BasicScene): void {
  buildStackABC(scene);
  modifyLine({ scene, file: 'app.txt', lineIdx: 10, newValue: 'line11-b-mod' });
  const plan = absorbDryRun(scene);
  expect(plan.hunks).to.have.lengthOf(1);
  expect(plan.hunks[0].target).to.equal('b');
}

function testRouteIndependentHunks(scene: BasicScene): void {
  buildStackABC(scene);
  const lines = readFileLines(scene, 'app.txt');
  lines[2] = 'line3-a-tweak';
  lines[17] = 'line18-c-tweak';
  writeFileLines(scene, 'app.txt', lines);
  const plan = absorbDryRun(scene);
  expect(plan.hunks).to.have.lengthOf(2);
  const targets = plan.hunks.map((h) => h.target).sort();
  expect(targets).to.deep.equal(['a', 'c']);
}

function testNoCandidate(scene: BasicScene): void {
  writeFileLines(scene, 'app.txt', ['line1-a']);
  scene.repo.runGitCommand(['add', '.']);
  scene.repo.runCliCommand(['branch', 'create', 'a', '-m', 'a-commit']);
  writeFileLines(scene, 'app.txt', ['line1-a', 'line2-a']);
  scene.repo.runGitCommand(['add', '.']);
  scene.repo.runCliCommand(['branch', 'create', 'b', '-m', 'b-commit']);
  fs.writeFileSync(path.join(scene.repo.dir, '1_test.txt'), 'main-only edit\n');
  const plan = absorbDryRun(scene);
  expect(plan.hunks).to.have.lengthOf(1);
  expect(plan.hunks[0].target).to.equal('unsure');
  expect(plan.hunks[0].candidates).to.deep.equal([]);
}

function testNewFileDescendant(scene: BasicScene): void {
  writeFileLines(scene, 'app.txt', ['shared-line-a']);
  scene.repo.runGitCommand(['add', '.']);
  scene.repo.runCliCommand(['branch', 'create', 'a', '-m', 'a-commit']);
  writeFileLines(scene, 'b-only.txt', ['from-b']);
  scene.repo.runGitCommand(['add', '.']);
  scene.repo.runCliCommand(['branch', 'create', 'b', '-m', 'b-commit']);
  scene.repo.runCliCommand(['branch', 'checkout', 'a']);
  writeFileLines(scene, 'b-only.txt', ['from-a-side']);
  scene.repo.runGitCommand(['add', '-N', 'b-only.txt']);
  const plan = absorbDryRun(scene);
  expect(plan.hunks).to.have.lengthOf(1);
  expect(plan.hunks[0].target).to.equal('b');
  expect(plan.hunks[0].candidates).to.deep.equal(['b']);
}

function testAmbiguousBlame(scene: BasicScene): void {
  buildStackABC(scene);
  const lines = readFileLines(scene, 'app.txt');
  lines[6] = 'line7-edit'; // owned by a
  lines[7] = 'line8-edit'; // owned by b
  writeFileLines(scene, 'app.txt', lines);
  const plan = absorbDryRun(scene);
  expect(plan.hunks).to.have.lengthOf(1);
  expect(plan.hunks[0].target).to.equal('unsure');
  expect(plan.hunks[0].candidates.sort()).to.deep.equal(['a', 'b']);
}

function testMultiHunkSingleFile(scene: BasicScene): void {
  buildStackABC(scene);
  const lines = readFileLines(scene, 'app.txt');
  lines[1] = 'line2-a-edit';
  lines[10] = 'line11-b-edit';
  lines[19] = 'line20-c-edit';
  writeFileLines(scene, 'app.txt', lines);
  const plan = absorbDryRun(scene);
  expect(
    plan.hunks.length,
    JSON.stringify(plan.hunks.map((h) => h.id))
  ).to.be.at.least(2);
  const targets = new Set(plan.hunks.map((h) => h.target));
  expect(targets.has('a') || targets.has('b'), 'a or b present').to.be.true;
  expect(targets.has('c'), 'c present').to.be.true;
}

function testBinaryUnsure(scene: BasicScene): void {
  buildStackABC(scene);
  const binPath = path.join(scene.repo.dir, 'bin.dat');
  fs.writeFileSync(binPath, Buffer.from([0x00, 0x01, 0x02, 0x03]));
  scene.repo.checkoutBranch('a');
  scene.repo.runGitCommand(['add', binPath]);
  scene.repo.runGitCommand(['commit', '-m', 'add binary']);
  scene.repo.runCliCommand(['stack', 'restack']);
  scene.repo.runCliCommand(['branch', 'checkout', 'c']);
  fs.writeFileSync(binPath, Buffer.from([0x00, 0x01, 0x02, 0x09]));
  const plan = absorbDryRun(scene);
  const allUnsure = plan.hunks.every((h) => h.target === 'unsure');
  const flagged =
    plan.binaryFiles.length > 0 || plan.hunks.some((h) => h.isBinary);
  expect(allUnsure || flagged, JSON.stringify(plan)).to.be.true;
}

// -- apply tests -----------------------------------------------------------

function testAutoApply(scene: BasicScene): void {
  buildStackABC(scene);
  modifyLine({
    scene,
    file: 'app.txt',
    lineIdx: 2,
    newValue: 'line3-a-absorbed',
  });

  const aShaBefore = shaOf(scene, 'a');
  const bShaBefore = shaOf(scene, 'b');
  const cShaBefore = shaOf(scene, 'c');

  const result = runAbsorb(scene, ['--apply']);
  expect(result.status, result.stderr || result.stdout).to.equal(0);

  expect(shaOf(scene, 'a')).to.not.equal(aShaBefore);
  expect(shaOf(scene, 'b')).to.not.equal(bShaBefore);
  expect(shaOf(scene, 'c')).to.not.equal(cShaBefore);

  const aContent = scene.repo.runGitCommandAndGetOutput(['show', 'a:app.txt']);
  expect(aContent).to.include('line3-a-absorbed');

  const cContent = scene.repo.runGitCommandAndGetOutput(['show', 'c:app.txt']);
  expect(cContent).to.include('line3-a-absorbed');
  expect(cContent).to.include('line21-c');

  const status = scene.repo.runGitCommandAndGetOutput([
    'status',
    '--porcelain',
  ]);
  expect(status).to.equal('');
}

function testRefuseUnsureApply(scene: BasicScene): void {
  writeFileLines(scene, 'app.txt', ['line1', 'line2']);
  scene.repo.runGitCommand(['add', '.']);
  scene.repo.runCliCommand(['branch', 'create', 'a', '-m', 'a-commit']);
  fs.writeFileSync(
    path.join(scene.repo.dir, '1_test.txt'),
    'main-file changed\n'
  );
  const result = runAbsorb(scene, ['--apply']);
  expect(result.status).to.not.equal(0);
  expect(result.stderr + result.stdout).to.match(/unsure/i);
  const status = scene.repo.runGitCommandAndGetOutput([
    'status',
    '--porcelain',
  ]);
  expect(status).to.not.equal('');
}

function testKeepUnsure(scene: BasicScene): void {
  buildStackABC(scene);
  modifyLine({
    scene,
    file: 'app.txt',
    lineIdx: 2,
    newValue: 'line3-a-routed',
  });
  fs.writeFileSync(path.join(scene.repo.dir, '1_test.txt'), 'unsure change\n');
  const result = runAbsorb(scene, ['--apply', '--keep-unsure']);
  expect(result.status, result.stderr || result.stdout).to.equal(0);
  const aContent = scene.repo.runGitCommandAndGetOutput(['show', 'a:app.txt']);
  expect(aContent).to.include('line3-a-routed');
  const status = scene.repo.runGitCommandAndGetOutput([
    'status',
    '--porcelain',
  ]);
  expect(status).to.match(/1_test\.txt/);
}

function testMultiBranchApply(scene: BasicScene): void {
  buildStackABC(scene);
  const lines = readFileLines(scene, 'app.txt');
  lines[2] = 'line3-to-a';
  lines[17] = 'line18-to-c';
  writeFileLines(scene, 'app.txt', lines);
  const result = runAbsorb(scene, ['--apply']);
  expect(result.status, result.stderr || result.stdout).to.equal(0);

  const aContent = scene.repo.runGitCommandAndGetOutput(['show', 'a:app.txt']);
  expect(aContent).to.include('line3-to-a');
  expect(aContent).to.not.include('line18-to-c');

  const bContent = scene.repo.runGitCommandAndGetOutput(['show', 'b:app.txt']);
  expect(bContent).to.include('line3-to-a');
  expect(bContent).to.not.include('line18-to-c');

  const cContent = scene.repo.runGitCommandAndGetOutput(['show', 'c:app.txt']);
  expect(cContent).to.include('line3-to-a');
  expect(cContent).to.include('line18-to-c');

  const status = scene.repo.runGitCommandAndGetOutput([
    'status',
    '--porcelain',
  ]);
  expect(status).to.equal('');
}

// -- plan I/O tests --------------------------------------------------------

function testPlanOverride(scene: BasicScene): void {
  buildStackABC(scene);
  modifyLine({
    scene,
    file: 'app.txt',
    lineIdx: 2,
    newValue: 'line3-via-plan',
  });
  const planPath = path.join(scene.repo.dir, 'plan.json');
  runAbsorb(scene, ['--out', planPath]);
  expect(fs.existsSync(planPath)).to.be.true;
  const plan = JSON.parse(fs.readFileSync(planPath, 'utf-8')) as TPlan;
  plan.hunks[0].target = 'b';
  fs.writeFileSync(planPath, JSON.stringify(plan, null, 2));
  const result = runAbsorb(scene, ['--plan', planPath, '--apply']);
  expect(result.status, result.stderr || result.stdout).to.equal(0);
  const bContent = scene.repo.runGitCommandAndGetOutput(['show', 'b:app.txt']);
  expect(bContent).to.include('line3-via-plan');
  const aContent = scene.repo.runGitCommandAndGetOutput(['show', 'a:app.txt']);
  expect(aContent).to.not.include('line3-via-plan');
}

function testRejectUnknownBranchPlan(scene: BasicScene): void {
  buildStackABC(scene);
  modifyLine({ scene, file: 'app.txt', lineIdx: 2, newValue: 'tweak' });
  const planPath = path.join(scene.repo.dir, 'plan.json');
  runAbsorb(scene, ['--out', planPath]);
  const plan = JSON.parse(fs.readFileSync(planPath, 'utf-8')) as TPlan;
  plan.hunks[0].target = 'nonexistent-branch';
  fs.writeFileSync(planPath, JSON.stringify(plan, null, 2));
  const result = runAbsorb(scene, ['--plan', planPath, '--apply']);
  expect(result.status).to.not.equal(0);
  expect(result.stderr + result.stdout).to.match(/nonexistent-branch/);
}

function testSkipTarget(scene: BasicScene): void {
  buildStackABC(scene);
  modifyLine({
    scene,
    file: 'app.txt',
    lineIdx: 2,
    newValue: 'keep-in-tree',
  });
  const planPath = path.join(scene.repo.dir, 'plan.json');
  runAbsorb(scene, ['--out', planPath]);
  const plan = JSON.parse(fs.readFileSync(planPath, 'utf-8')) as TPlan;
  plan.hunks[0].target = 'skip';
  fs.writeFileSync(planPath, JSON.stringify(plan, null, 2));
  const result = runAbsorb(scene, ['--plan', planPath, '--apply']);
  expect(result.status, result.stderr || result.stdout).to.equal(0);
  const status = scene.repo.runGitCommandAndGetOutput([
    'status',
    '--porcelain',
  ]);
  expect(status).to.match(/app\.txt/);
  const aContent = scene.repo.runGitCommandAndGetOutput(['show', 'a:app.txt']);
  expect(aContent).to.not.include('keep-in-tree');
}

function testPlanWriteToFile(scene: BasicScene): void {
  buildStackABC(scene);
  modifyLine({ scene, file: 'app.txt', lineIdx: 2, newValue: 'line3-x' });
  const planPath = path.join(scene.repo.dir, 'plan.json');
  const result = runAbsorb(scene, ['--out', planPath]);
  expect(result.status).to.equal(0);
  expect(fs.existsSync(planPath)).to.be.true;
  const plan = JSON.parse(fs.readFileSync(planPath, 'utf-8'));
  expect(plan.hunks[0].target).to.equal('a');
}

function testPlanShape(scene: BasicScene): void {
  buildStackABC(scene);
  modifyLine({ scene, file: 'app.txt', lineIdx: 2, newValue: 'line3-z' });
  const plan = absorbDryRun(scene);
  expect(plan.hunks[0].preview).to.match(/@@ /);
  expect(plan.hunks[0].reason).to.be.a('string').and.not.empty;
  expect(plan.hunks[0].candidates).to.be.an('array');
  expect(plan.notes.join('\n')).to.match(/Ancestor branches/);
  expect(plan.notes.join('\n')).to.match(/Descendant branches/);
}

function testDescendantViaPlan(scene: BasicScene): void {
  writeFileLines(scene, 'app.txt', aBlock());
  scene.repo.runGitCommand(['add', '.']);
  scene.repo.runCliCommand(['branch', 'create', 'a', '-m', 'a-commit']);
  writeFileLines(scene, 'app.txt', [...aBlock(), ...bBlock()]);
  scene.repo.runGitCommand(['add', '.']);
  scene.repo.runCliCommand(['branch', 'create', 'b', '-m', 'b-commit']);
  scene.repo.runCliCommand(['branch', 'checkout', 'a']);
  modifyLine({ scene, file: 'app.txt', lineIdx: 2, newValue: 'line3-on-b' });
  const planPath = path.join(scene.repo.dir, 'plan.json');
  runAbsorb(scene, ['--out', planPath]);
  const plan = JSON.parse(fs.readFileSync(planPath, 'utf-8')) as TPlan;
  plan.hunks[0].target = 'b';
  fs.writeFileSync(planPath, JSON.stringify(plan, null, 2));
  const result = runAbsorb(scene, ['--plan', planPath, '--apply']);
  expect(result.status, result.stderr || result.stdout).to.equal(0);
  const aContent = scene.repo.runGitCommandAndGetOutput(['show', 'a:app.txt']);
  expect(aContent).to.not.include('line3-on-b');
  const bContent = scene.repo.runGitCommandAndGetOutput(['show', 'b:app.txt']);
  expect(bContent).to.include('line3-on-b');
  expect(scene.repo.currentBranchName()).to.equal('a');
}

// -- failure tests ---------------------------------------------------------

function testRefuseFromTrunk(scene: BasicScene): void {
  scene.repo.checkoutBranch('main');
  fs.writeFileSync(path.join(scene.repo.dir, '1_test.txt'), 'whatever\n');
  const result = runAbsorb(scene, []);
  expect(result.status).to.not.equal(0);
  expect(result.stderr + result.stdout).to.match(/trunk/i);
}

function testBlockedDuringRebase(scene: BasicScene): void {
  buildStackABC(scene);
  modifyLine({ scene, file: 'app.txt', lineIdx: 2, newValue: 'conflict-A' });
  scene.repo.runGitCommand(['add', '.']);
  scene.repo.runGitCommand(['commit', '-m', 'conflict-prep']);
  scene.repo.checkoutBranch('a');
  modifyLine({ scene, file: 'app.txt', lineIdx: 2, newValue: 'conflict-B' });
  scene.repo.runGitCommand(['add', '.']);
  scene.repo.runGitCommand(['commit', '--amend', '--no-edit']);
  scene.repo.runGitCommand(['rebase', 'c']);
  if (scene.repo.rebaseInProgress()) {
    const result = runAbsorb(scene, []);
    expect(result.status).to.not.equal(0);
    scene.repo.runGitCommand(['rebase', '--abort']);
  }
}

function testPatchConflict(scene: BasicScene): void {
  buildStackABC(scene);
  const lines = readFileLines(scene, 'app.txt');
  lines[17] = 'line18-edit-on-c-context';
  writeFileLines(scene, 'app.txt', lines);
  const planPath = path.join(scene.repo.dir, 'plan.json');
  runAbsorb(scene, ['--out', planPath]);
  const plan = JSON.parse(fs.readFileSync(planPath, 'utf-8')) as TPlan;
  plan.hunks[0].target = 'a';
  fs.writeFileSync(planPath, JSON.stringify(plan, null, 2));
  const result = runAbsorb(scene, ['--plan', planPath, '--apply']);
  expect(result.status).to.not.equal(0);
}

function testPlanMismatch(scene: BasicScene): void {
  buildStackABC(scene);
  modifyLine({ scene, file: 'app.txt', lineIdx: 2, newValue: 'line3-q' });
  const planPath = path.join(scene.repo.dir, 'plan.json');
  runAbsorb(scene, ['--out', planPath]);
  modifyLine({
    scene,
    file: 'app.txt',
    lineIdx: 17,
    newValue: 'line18-extra',
  });
  const result = runAbsorb(scene, ['--plan', planPath, '--apply']);
  expect(result.status).to.not.equal(0);
  expect(result.stderr + result.stdout).to.match(/not in the supplied plan/);
}

function testRefusesWhenRestackBranchIsCheckedOutElsewhere(
  scene: BasicScene
): void {
  buildStackABC(scene);
  modifyLine({
    scene,
    file: 'app.txt',
    lineIdx: 2,
    newValue: 'line3-preserved-after-worktree-block',
  });

  const linkedWorktreePath = path.join(
    scene.repo.dir,
    '..',
    'linked-b-worktree'
  );
  scene.repo.runGitCommand(['worktree', 'add', linkedWorktreePath, 'b']);

  const result = runAbsorb(scene, ['--apply']);
  expect(result.status).to.not.equal(0);
  expect(result.stderr + result.stdout).to.match(
    /checked out in another worktree/i
  );
  expect(result.stderr + result.stdout).to.include('b is checked out');
  expect(readFileLines(scene, 'app.txt')[2]).to.equal(
    'line3-preserved-after-worktree-block'
  );
  const status = scene.repo.runGitCommandAndGetOutput([
    'status',
    '--porcelain',
  ]);
  expect(status).to.match(/app\.txt/);
}

const scene = new BasicScene();

describe(`(${scene}): absorb routing`, function () {
  configureTest(this, scene);
  it('emits an empty plan on no changes', () => testEmptyChanges(scene));
  it('routes a hunk to an ancestor via blame', () =>
    testRouteToAncestor(scene));
  it('routes a hunk to a mid-stack ancestor', () => testRouteToMidStack(scene));
  it('routes independent hunks separately', () =>
    testRouteIndependentHunks(scene));
  it('marks unsure when no stack branch touches the file', () =>
    testNoCandidate(scene));
  it('routes new-file changes to a single descendant', () =>
    testNewFileDescendant(scene));
  it('marks ambiguous blame as unsure with candidates', () =>
    testAmbiguousBlame(scene));
  it('routes multi-hunk single file by region', () =>
    testMultiHunkSingleFile(scene));
  it('marks binary file changes as unsure', () => testBinaryUnsure(scene));
});

describe(`(${scene}): absorb apply`, function () {
  configureTest(this, scene);
  it('applies the auto plan and amends + restacks', () => testAutoApply(scene));
  it('refuses --apply when hunks are unsure', () =>
    testRefuseUnsureApply(scene));
  it('--keep-unsure leaves unsure hunks in the worktree', () =>
    testKeepUnsure(scene));
  it('multi-branch apply: routes two hunks to two branches', () =>
    testMultiBranchApply(scene));
});

describe(`(${scene}): absorb plan I/O`, function () {
  configureTest(this, scene);
  it('honors an edited plan file', () => testPlanOverride(scene));
  it('rejects plans referencing unknown branches', () =>
    testRejectUnknownBranchPlan(scene));
  it('skip target leaves hunk in worktree without erroring', () =>
    testSkipTarget(scene));
  it('writes plan to file with --out', () => testPlanWriteToFile(scene));
  it('plan JSON contains preview/reason/candidates/notes', () =>
    testPlanShape(scene));
  it('applies a descendant-targeted hunk via plan override', () =>
    testDescendantViaPlan(scene));
});

describe(`(${scene}): absorb failure modes`, function () {
  configureTest(this, scene);
  it('refuses to run from trunk', () => testRefuseFromTrunk(scene));
  it('blocks when a rebase is in progress', () =>
    testBlockedDuringRebase(scene));
  it('errors when a patch cannot apply cleanly to its target', () =>
    testPatchConflict(scene));
  it('rejects when worktree has hunks not in the supplied plan', () =>
    testPlanMismatch(scene));
  it(
    'preserves worktree changes when a restack branch is checked out elsewhere',
    () => testRefusesWhenRestackBranchIsCheckedOutElsewhere(scene)
  );
});
