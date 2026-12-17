/**
 * Client-side search normalization and grading matching `kernel_data_query`'s
 * SQL `search` clause (`packages/schema-compiler/src/sql_runtime/search.rs`).
 *
 * Grades:
 *   0 — exact match
 *   1 — prefix match
 *   2 — word-start match
 *   3 — substring match
 *   4 — fuzzy match (every query term starts a word or is within OSA distance:
 *       0 edits for <4 chars, 1 for 4–7 chars, 2 for 8+ chars)
 *   null — no match
 */

export type SearchMatchGrade = 0 | 1 | 2 | 3 | 4;

const COMBINING_MARKS = /[\u0300-\u036f]/gu;
const WHITESPACE_RUN = /\s+/gu;
const NON_WORD_CHAR = /[^\p{L}\p{N}]/u;
const NON_WORD_SPLIT = /[^\p{L}\p{N}]+/gu;

export function normalizeSearchText(value: string): string | null {
  const normalized = value
    .normalize("NFD")
    .replace(COMBINING_MARKS, "")
    .toLowerCase()
    .replace(WHITESPACE_RUN, " ")
    .trim();
  return normalized.length > 0 ? normalized : null;
}

/**
 * Optimal string alignment distance (Damerau-Levenshtein with adjacent
 * transpositions), stopping early once every cell in a row exceeds `maxDistance`.
 */
export function optimalStringAlignmentDistance(a: string, b: string, maxDistance: number): number {
  const aChars = [...a];
  const bChars = [...b];
  const aLength = aChars.length;
  const bLength = bChars.length;

  if (Math.abs(aLength - bLength) > maxDistance) return maxDistance + 1;
  if (aLength === 0 || bLength === 0) return Math.max(aLength, bLength);

  let beforePrevious: number[] | null = null;
  let previous = Array.from({ length: bLength + 1 }, (_, index) => index);

  for (let i = 1; i <= aLength; i += 1) {
    const current = Array.from({ length: bLength + 1 }, () => 0);
    current[0] = i;
    let rowMin = i;
    const aChar = aChars[i - 1]!;

    for (let j = 1; j <= bLength; j += 1) {
      const bChar = bChars[j - 1]!;
      let best = Math.min(
        previous[j]! + 1,
        current[j - 1]! + 1,
        previous[j - 1]! + (aChar === bChar ? 0 : 1),
      );
      if (
        i > 1 &&
        j > 1 &&
        beforePrevious !== null &&
        aChar === bChars[j - 2] &&
        aChars[i - 2] === bChar
      ) {
        best = Math.min(best, beforePrevious[j - 2]! + 1);
      }
      current[j] = best;
      if (best < rowMin) rowMin = best;
    }

    if (rowMin > maxDistance) return maxDistance + 1;
    beforePrevious = previous;
    previous = current;
  }

  return Math.min(previous[bLength]!, maxDistance + 1);
}

/**
 * Grades how a candidate string matches a query string using the same rule as
 * `kernel_search_grade(candidate, query)`.
 */
export function gradeSearchMatch(candidate: string, query: string): SearchMatchGrade | null {
  const normCandidate = normalizeSearchText(candidate);
  const normQuery = normalizeSearchText(query);
  if (normCandidate === null || normQuery === null) return null;

  if (normCandidate === normQuery) return 0;
  if (normCandidate.startsWith(normQuery)) return 1;

  let foundAt = normCandidate.indexOf(normQuery);
  if (foundAt !== -1) {
    while (foundAt !== -1) {
      if (foundAt === 0 || NON_WORD_CHAR.test(normCandidate[foundAt - 1]!)) {
        return 2;
      }
      foundAt = normCandidate.indexOf(normQuery, foundAt + 1);
    }
    return 3;
  }

  const words = normCandidate.split(NON_WORD_SPLIT).filter(Boolean);
  const terms = normQuery.split(" ").filter(Boolean);

  for (const term of terms) {
    const termChars = [...term];
    const allowed = termChars.length < 4 ? 0 : termChars.length < 8 ? 1 : 2;
    let matched = false;

    for (const word of words) {
      if (word.startsWith(term)) {
        matched = true;
        break;
      }
      if (allowed > 0) {
        const wordChars = [...word];
        if (wordChars.length < termChars.length - allowed) continue;
        const wordPrefix = wordChars.slice(0, termChars.length).join("");
        if (
          optimalStringAlignmentDistance(term, word, allowed) <= allowed ||
          optimalStringAlignmentDistance(term, wordPrefix, allowed) <= allowed
        ) {
          matched = true;
          break;
        }
      }
    }

    if (!matched) return null;
  }

  return 4;
}

export type RankableJumpResult = {
  modelId: string;
  recordId: string;
  label: string;
  subtitle?: string;
  /** Additional searchable strings returned by the model (e.g. aliases, email, code). */
  searchTexts?: readonly string[];
  /** Optional explicit grade if the caller already computed or received one. */
  matchGrade?: SearchMatchGrade | null;
};

/**
 * Ranks cross-model results using the kernel search grade (`0` exact .. `4` fuzzy),
 * falling back to grade `5` for records matched by the backend on non-displayed fields,
 * then preserving model declaration order, then alphabetical label.
 */
export function rankJumpPaletteResults<T extends RankableJumpResult>(
  results: readonly T[],
  query: string,
  modelOrder?: ReadonlyMap<string, number>,
): T[] {
  const scored = results.map((result, index) => {
    let bestGrade: number = result.matchGrade ?? 5;
    if (result.matchGrade === undefined) {
      const candidates: string[] = [result.label];
      if (result.subtitle) candidates.push(result.subtitle);
      if (result.searchTexts) candidates.push(...result.searchTexts);
      for (const candidate of candidates) {
        const grade = gradeSearchMatch(candidate, query);
        if (grade !== null && grade < bestGrade) {
          bestGrade = grade;
          if (bestGrade === 0) break;
        }
      }
    }
    return {
      result,
      grade: bestGrade,
      modelRank: modelOrder?.get(result.modelId) ?? Number.MAX_SAFE_INTEGER,
      index,
    };
  });

  scored.sort((a, b) => {
    if (a.grade !== b.grade) return a.grade - b.grade;
    if (a.modelRank !== b.modelRank) return a.modelRank - b.modelRank;
    const labelCompare = a.result.label.localeCompare(b.result.label, undefined, {
      sensitivity: "base",
    });
    if (labelCompare !== 0) return labelCompare;
    return a.index - b.index;
  });

  return scored.map((entry) => entry.result);
}
