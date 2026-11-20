import { describe, expect, it } from 'vitest';
import { renderDeliveryAssessment } from '../src/agent/response-renderer.js';
import { mockPlanningDataset } from '../src/data/mock-data.js';
import { reviewAndGroundResponse, validateGroundedResponse } from '../src/intelligence/grounding-gate.js';
import { NoopResponseReviewer, reviewWithTimeout, type ResponseReviewer } from '../src/intelligence/response-reviewer.js';
import { buildDeliveryPlan } from '../src/planning/planner.js';
import { validateDeliveryAssessment } from '../src/validation/response-validator.js';

const canonicalFacts = [
  '**Decision: AT RISK**',
  'Requested delivery date: Nov 30, 2026 (2026-11-30)',
  '640 h gross - 120 h unavailable - 238 h committed = 282 h available',
  'Risk on PDS-117632 with Resource B',
  'Planning risk index: 53/100'
].join('\n');

describe('pre-answer intelligence layer', () => {
  it('accepts wording changes that preserve all protected facts', () => {
    const candidate = `Manager summary:\n${canonicalFacts}\nReview the trade-offs before committing.`;

    expect(validateGroundedResponse(canonicalFacts, candidate)).toEqual([]);
  });

  it('rejects changed dates and hours', () => {
    const candidate = canonicalFacts
      .replace('2026-11-30', '2026-12-01')
      .replace('282 h available', '300 h available');

    expect(validateGroundedResponse(canonicalFacts, candidate)).toEqual(expect.arrayContaining([
      expect.stringContaining('omitted protected facts'),
      expect.stringContaining('introduced protected facts')
    ]));
  });

  it('rejects invented probabilities and unsupported certainty', () => {
    const candidate = `${canonicalFacts}\nThe delivery probability is 78%, and the team will definitely deliver.`;

    const issues = validateGroundedResponse(canonicalFacts, candidate);
    expect(issues).toContain('Reviewer introduced a percentage not present in the validated evidence.');
    expect(issues).toContain('Reviewer introduced unsupported certainty.');
  });

  it('falls back to the canonical answer when an approved reviewer changes a fact', async () => {
    const assessment = validateDeliveryAssessment(
      mockPlanningDataset,
      buildDeliveryPlan(mockPlanningDataset),
      'PDS-117632'
    );
    const canonical = renderDeliveryAssessment(assessment);
    const reviewer: ResponseReviewer = {
      async review() {
        return {
          status: 'APPROVED',
          response: canonical.replace('2026-12-17', '2026-12-18')
        };
      }
    };

    const result = await reviewAndGroundResponse(canonical, assessment, reviewer);

    expect(result.usedReviewer).toBe(false);
    expect(result.response).toBe(canonical);
    expect(result.issues).toEqual(expect.arrayContaining([expect.stringContaining('protected facts')]));
  });

  it('uses the canonical renderer while review is disabled', async () => {
    const assessment = validateDeliveryAssessment(
      mockPlanningDataset,
      buildDeliveryPlan(mockPlanningDataset),
      'PDS-117632'
    );
    const canonical = renderDeliveryAssessment(assessment);

    const result = await reviewAndGroundResponse(canonical, assessment, new NoopResponseReviewer());

    expect(result.response).toBe(canonical);
    expect(result.usedReviewer).toBe(false);
  });

  it('falls back when a reviewer times out', async () => {
    const reviewer: ResponseReviewer = {
      review: () => new Promise(() => undefined)
    };

    const result = await reviewWithTimeout(reviewer, {
      canonicalResponse: canonicalFacts,
      assessment: validateDeliveryAssessment(
        mockPlanningDataset,
        buildDeliveryPlan(mockPlanningDataset),
        'PDS-117632'
      )
    }, 5);

    expect(result.status).toBe('REJECTED');
    expect(result.issues).toContain('Response reviewer timed out.');
  });
});
