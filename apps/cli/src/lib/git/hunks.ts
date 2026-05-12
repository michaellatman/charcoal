import { runGitCommand } from './runner';

export type THunk = {
  id: string;
  file: string;
  oldFile: string;
  isNewFile: boolean;
  isDeletedFile: boolean;
  isBinary: boolean;
  isRename: boolean;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  header: string;
  body: string;
  fileHeader: string;
};

export type TParsedDiff = {
  hunks: THunk[];
  binaryFiles: string[];
};

export function getWorktreeDiff(): string {
  return runGitCommand({
    args: [
      'diff',
      'HEAD',
      '--no-color',
      '--no-ext-diff',
      '--no-renames',
      '--binary',
      '--unified=3',
      '--',
    ],
    onError: 'throw',
    resource: 'absorbGetDiff',
    options: { noTrim: true },
  });
}

export function parseUnifiedDiff(diffText: string): TParsedDiff {
  const hunks: THunk[] = [];
  const binaryFiles: string[] = [];
  if (!diffText) {
    return { hunks, binaryFiles };
  }
  const lines = diffText.split('\n');

  let fileHeader = '';
  let oldFile = '';
  let newFile = '';
  let isNewFile = false;
  let isDeletedFile = false;
  let isBinary = false;
  let isRename = false;
  let hunkIndexInFile = 0;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.startsWith('diff --git ')) {
      fileHeader = line + '\n';
      oldFile = '';
      newFile = '';
      isNewFile = false;
      isDeletedFile = false;
      isBinary = false;
      isRename = false;
      hunkIndexInFile = 0;
      i++;
      while (
        i < lines.length &&
        !lines[i].startsWith('diff --git ') &&
        !lines[i].startsWith('@@ ')
      ) {
        const cur = lines[i];
        fileHeader += cur + '\n';
        if (cur.startsWith('new file mode')) isNewFile = true;
        else if (cur.startsWith('deleted file mode')) isDeletedFile = true;
        else if (cur.startsWith('rename from ')) isRename = true;
        else if (cur.startsWith('GIT binary patch')) isBinary = true;
        else if (cur.startsWith('Binary files ')) isBinary = true;
        else if (cur.startsWith('--- ')) {
          const m = cur.match(/^---\s+(?:a\/)?(.*)$/);
          if (m) oldFile = m[1] === '/dev/null' ? '' : m[1];
        } else if (cur.startsWith('+++ ')) {
          const m = cur.match(/^\+\+\+\s+(?:b\/)?(.*)$/);
          if (m) newFile = m[1] === '/dev/null' ? '' : m[1];
        }
        i++;
      }
      if (isBinary) {
        binaryFiles.push(newFile || oldFile);
      }
      continue;
    }
    if (line.startsWith('@@ ')) {
      const m = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/);
      if (!m) {
        i++;
        continue;
      }
      const oldStart = Number(m[1]);
      const oldLines = m[2] === undefined ? 1 : Number(m[2]);
      const newStart = Number(m[3]);
      const newLines = m[4] === undefined ? 1 : Number(m[4]);
      const headerLine = line;
      i++;
      const bodyLines: string[] = [];
      while (
        i < lines.length &&
        !lines[i].startsWith('diff --git ') &&
        !lines[i].startsWith('@@ ')
      ) {
        bodyLines.push(lines[i]);
        i++;
      }
      // bodyLines may have a trailing empty string from the final newline split.
      // Preserve it; we will join with \n.
      const filePath = newFile || oldFile;
      const id = `${filePath}#${hunkIndexInFile}@${oldStart},${oldLines}->${newStart},${newLines}`;
      hunks.push({
        id,
        file: filePath,
        oldFile: oldFile || filePath,
        isNewFile,
        isDeletedFile,
        isBinary,
        isRename,
        oldStart,
        oldLines,
        newStart,
        newLines,
        header: headerLine,
        body: bodyLines.join('\n'),
        fileHeader,
      });
      hunkIndexInFile++;
      continue;
    }
    i++;
  }
  return { hunks, binaryFiles };
}

// Build a valid unified-diff patch containing only the specified hunks.
// Groups hunks by their original fileHeader so each file appears once.
export function buildPatchFromHunks(hunks: THunk[]): string {
  if (hunks.length === 0) return '';
  const byHeader: { header: string; hunks: THunk[] }[] = [];
  for (const h of hunks) {
    const existing = byHeader.find((g) => g.header === h.fileHeader);
    if (existing) existing.hunks.push(h);
    else byHeader.push({ header: h.fileHeader, hunks: [h] });
  }
  const parts: string[] = [];
  for (const group of byHeader) {
    parts.push(group.header);
    for (const hunk of group.hunks) {
      parts.push(hunk.header + '\n');
      // body already contains its own trailing newline because of how we split.
      // The last hunk's body has a trailing empty element. Re-attach so the
      // patch ends with a newline.
      parts.push(hunk.body);
      if (!hunk.body.endsWith('\n')) parts.push('\n');
    }
  }
  return parts.join('');
}
