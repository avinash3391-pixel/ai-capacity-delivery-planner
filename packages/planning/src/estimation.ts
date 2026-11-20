import type { EffortEstimate, PlanningDataset } from '@planner/domain';
import { roundHours } from './dates.js';
import { quantile } from './forecast.js';
import { canonicalSkill } from './skills.js';

export const MIN_SIMILAR_RECORDS = 3;
const MIN_SIMILARITY = 0.2;
const STOP_WORDS = new Set(['the', 'and', 'for', 'with', 'from', 'into', 'add', 'new', 'update']);

export interface EffortQuery {
  title: string;
  requiredSkills: string[];
  /** When supplied, history is used to correct this estimate instead of predicting raw effort. */
  estimateHours?: number;
}

function tokens(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((token) => token.length >= 3 && !STOP_WORDS.has(token))
  );
}

function jaccard(left: Set<string>, right: Set<string>): number {
  let shared = 0;
  for (const value of left) if (right.has(value)) shared++;
  const union = left.size + right.size - shared;
  return union ? shared / union : 0;
}

const skillSet = (skills: string[]) => new Set(skills.map((skill) => canonicalSkill(skill).toLowerCase()));

/** Effort range from the most similar completed work (title terms and required skills, plus optional semantic scores). */
export function estimateEffort(
  dataset: PlanningDataset,
  query: EffortQuery,
  maxMatches = 5,
  semanticScores?: Map<string, number>
): EffortEstimate {
  const queryTokens = tokens(query.title);
  const querySkills = skillSet(query.requiredSkills);
  const matches = (dataset.history ?? [])
    .map((record) => {
      const lexical =
        0.5 * jaccard(queryTokens, tokens(record.title)) + 0.5 * jaccard(querySkills, skillSet(record.requiredSkills));
      return {
        record,
        similarity: semanticScores ? 0.5 * lexical + 0.5 * (semanticScores.get(record.id) ?? 0) : lexical
      };
    })
    .filter((match) => match.similarity >= MIN_SIMILARITY)
    .sort((a, b) => b.similarity - a.similarity || a.record.id.localeCompare(b.record.id))
    .slice(0, maxMatches);

  const evidence = matches.map(({ record, similarity }) => ({
    id: record.id,
    title: record.title,
    similarity: Math.round(similarity * 100) / 100,
    estimateHours: record.estimateHours,
    actualHours: record.actualHours
  }));
  if (matches.length < MIN_SIMILAR_RECORDS) {
    return { status: 'INSUFFICIENT_HISTORY', method: 'SIMILAR_HISTORY', sampleSize: matches.length, evidence };
  }

  const values = matches
    .map(({ record }) =>
      query.estimateHours ? (query.estimateHours * record.actualHours) / record.estimateHours : record.actualHours
    )
    .sort((a, b) => a - b);
  return {
    status: 'OK',
    method: 'SIMILAR_HISTORY',
    sampleSize: matches.length,
    p25Hours: roundHours(quantile(values, 0.25)),
    p50Hours: roundHours(quantile(values, 0.5)),
    p75Hours: roundHours(quantile(values, 0.75)),
    evidence
  };
}
