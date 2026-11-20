import type { ValidatedAssessment } from '../domain/assessment.js';
import type { ResponseReviewer } from './response-reviewer.js';
import { reviewWithTimeout } from './response-reviewer.js';

export interface GroundedResponseResult {
  response: string;
  usedReviewer: boolean;
  issues: string[];
}

export async function reviewAndGroundResponse(
  canonicalResponse: string,
  assessment: ValidatedAssessment,
  reviewer: ResponseReviewer
): Promise<GroundedResponseResult> {
  const review = await reviewWithTimeout(reviewer, { canonicalResponse, assessment });
  if (review.status !== 'APPROVED' || !review.response) {
    return {
      response: canonicalResponse,
      usedReviewer: false,
      issues: review.issues ?? []
    };
  }

  const groundingIssues = validateGroundedResponse(canonicalResponse, review.response);
  if (groundingIssues.length) {
    return {
      response: canonicalResponse,
      usedReviewer: false,
      issues: groundingIssues
    };
  }

  return { response: review.response, usedReviewer: true, issues: [] };
}

export function validateGroundedResponse(canonicalResponse: string, candidateResponse: string): string[] {
  const canonicalFacts = extractProtectedFacts(canonicalResponse);
  const candidateFacts = extractProtectedFacts(candidateResponse);
  const canonicalSet = new Set(canonicalFacts);
  const candidateSet = new Set(candidateFacts);
  const issues: string[] = [];

  const missingFacts = [...canonicalSet].filter((fact) => !candidateSet.has(fact));
  if (missingFacts.length) {
    issues.push(`Reviewer omitted protected facts: ${missingFacts.join(', ')}`);
  }

  const unexpectedFacts = [...candidateSet].filter((fact) => !canonicalSet.has(fact));
  if (unexpectedFacts.length) {
    issues.push(`Reviewer introduced protected facts: ${unexpectedFacts.join(', ')}`);
  }

  if (/\b\d+(?:\.\d+)?\s*%/.test(candidateResponse)) {
    issues.push('Reviewer introduced a percentage not present in the validated evidence.');
  }

  if (/\b(?:guaranteed|certain to deliver|will definitely deliver)\b/i.test(candidateResponse)) {
    issues.push('Reviewer introduced unsupported certainty.');
  }

  return issues;
}

function extractProtectedFacts(value: string): string[] {
  const patterns = [
    /\bDecision:\s*(?:FEASIBLE|AT RISK|NOT FEASIBLE|NOT ENOUGH CURRENT DATA)\b/g,
    /\b\d{4}-\d{2}-\d{2}\b/g,
    /\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2},\s+\d{4}\b/g,
    /\b\d+(?:\.\d+)?\s+h\b/g,
    /\b\d+\s+(?:working\s+)?days?\b/gi,
    /\b\d+\/100\b/g,
    /\bPDS-\d+\b/g,
    /\bTASK-\d+\b/g,
    /\bdep-[a-z0-9-]+\b/g,
    /\bResource\s+[A-Z0-9-]+\b/g
  ];

  return patterns.flatMap((pattern) => value.match(pattern) ?? []).map(normalizeFact);
}

function normalizeFact(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toUpperCase();
}
