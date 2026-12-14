import type { DiffLine } from "./types.ts";

export type ChangeRange = { start: number; end: number };

type Token = { text: string; start: number };

const MIN_UNCHANGED_RATIO = 0.3;
const MAX_LCS_CELLS = 1_000_000;

/**
 * Finds the changed part of each removed/added line pair (GitHub style). Keys
 * are indexes into `lines`. A change block is paired only when it holds the
 * same number of removed and added lines.
 */
export function findIntraLineChanges(
  lines: DiffLine[],
): Map<number, ChangeRange[]> {
  const changes = new Map<number, ChangeRange[]>();
  let i = 0;
  while (i < lines.length) {
    if (!isChangedLine(lines[i])) {
      i += 1;
      continue;
    }

    const removedIdx: number[] = [];
    const addedIdx: number[] = [];
    while (i < lines.length && isChangedLine(lines[i])) {
      if (lines[i].type === "removed") removedIdx.push(i);
      else addedIdx.push(i);
      i += 1;
    }
    if (removedIdx.length !== addedIdx.length) continue;

    for (let n = 0; n < removedIdx.length; n++) {
      const pair = diffLinePair(
        lines[removedIdx[n]].content,
        lines[addedIdx[n]].content,
      );
      if (!pair) continue;
      changes.set(removedIdx[n], pair.removed);
      changes.set(addedIdx[n], pair.added);
    }
  }
  return changes;
}

function isChangedLine(line: DiffLine): boolean {
  return line.type === "added" || line.type === "removed";
}

function diffLinePair(
  removedContent: string,
  addedContent: string,
): { removed: ChangeRange[]; added: ChangeRange[] } | null {
  const removedTokens = tokenize(removedContent);
  const addedTokens = tokenize(addedContent);

  const changedFlags = flagChangedTokens(removedTokens, addedTokens);
  if (!changedFlags) return null;

  const removed = buildRanges(removedTokens, changedFlags.removed);
  const added = buildRanges(addedTokens, changedFlags.added);
  if (removed.length === 0 && added.length === 0) return null;

  const removedUnchanged = removedContent.length - rangesLength(removed);
  const longest = Math.max(removedContent.length, addedContent.length);
  if (removedUnchanged / longest < MIN_UNCHANGED_RATIO) return null;

  return { removed, added };
}

function tokenize(content: string): Token[] {
  const tokens: Token[] = [];
  for (const match of content.matchAll(/\w+|\s+|[^\w\s]/g)) {
    tokens.push({ text: match[0], start: match.index });
  }
  return tokens;
}

function flagChangedTokens(
  removedTokens: Token[],
  addedTokens: Token[],
): { removed: boolean[]; added: boolean[] } | null {
  let prefix = 0;
  const shortest = Math.min(removedTokens.length, addedTokens.length);
  while (
    prefix < shortest &&
    removedTokens[prefix].text === addedTokens[prefix].text
  ) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < shortest - prefix &&
    removedTokens[removedTokens.length - 1 - suffix].text ===
      addedTokens[addedTokens.length - 1 - suffix].text
  ) {
    suffix += 1;
  }

  const removedMid = removedTokens.slice(prefix, removedTokens.length - suffix);
  const addedMid = addedTokens.slice(prefix, addedTokens.length - suffix);
  if (removedMid.length * addedMid.length > MAX_LCS_CELLS) return null;

  const kept = findCommonTokens(removedMid, addedMid);
  const removed = removedTokens.map(() => true);
  const added = addedTokens.map(() => true);
  for (let i = 0; i < prefix; i++) {
    removed[i] = false;
    added[i] = false;
  }
  for (let i = 1; i <= suffix; i++) {
    removed[removedTokens.length - i] = false;
    added[addedTokens.length - i] = false;
  }
  for (const [r, a] of kept) {
    removed[prefix + r] = false;
    added[prefix + a] = false;
  }
  return { removed, added };
}

/** Longest common subsequence of token text, as index pairs. */
function findCommonTokens(a: Token[], b: Token[]): Array<[number, number]> {
  const width = b.length + 1;
  const lengths = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lengths[i * width + j] =
        a[i].text === b[j].text
          ? lengths[(i + 1) * width + j + 1] + 1
          : Math.max(lengths[(i + 1) * width + j], lengths[i * width + j + 1]);
    }
  }

  const pairs: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i].text === b[j].text) {
      pairs.push([i, j]);
      i += 1;
      j += 1;
    } else if (lengths[(i + 1) * width + j] >= lengths[i * width + j + 1]) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return pairs;
}

/**
 * Merges changed tokens into ranges. A whitespace token between two changed
 * tokens joins them into one range.
 */
function buildRanges(tokens: Token[], changed: boolean[]): ChangeRange[] {
  const ranges: ChangeRange[] = [];
  let current: ChangeRange | null = null;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const end = token.start + token.text.length;
    const joinsGap =
      !changed[i] &&
      /^\s+$/.test(token.text) &&
      current !== null &&
      changed[i + 1] === true;
    if (changed[i] || joinsGap) {
      if (current) current.end = end;
      else {
        current = { start: token.start, end };
        ranges.push(current);
      }
    } else {
      current = null;
    }
  }
  return ranges;
}

function rangesLength(ranges: ChangeRange[]): number {
  let total = 0;
  for (const range of ranges) total += range.end - range.start;
  return total;
}
