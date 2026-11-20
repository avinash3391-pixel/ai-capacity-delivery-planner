import type { ValidatedAssessment } from '@planner/domain';

export interface ResponseReviewInput {
  canonicalResponse: string;
  assessment: ValidatedAssessment;
}

export interface ResponseReviewResult {
  status: 'APPROVED' | 'REJECTED' | 'SKIPPED';
  response?: string;
  issues?: string[];
}

export interface ResponseReviewer {
  review(input: ResponseReviewInput): Promise<ResponseReviewResult>;
}

export class NoopResponseReviewer implements ResponseReviewer {
  async review(): Promise<ResponseReviewResult> {
    return { status: 'SKIPPED' };
  }
}

export async function reviewWithTimeout(
  reviewer: ResponseReviewer,
  input: ResponseReviewInput,
  timeoutMs = 1500
): Promise<ResponseReviewResult> {
  let timeout: NodeJS.Timeout | undefined;
  try {
    const timeoutResult = new Promise<ResponseReviewResult>((resolve) => {
      timeout = setTimeout(
        () =>
          resolve({
            status: 'REJECTED',
            issues: ['Response reviewer timed out.']
          }),
        timeoutMs
      );
    });
    return await Promise.race([reviewer.review(input), timeoutResult]);
  } catch (error) {
    return {
      status: 'REJECTED',
      issues: [error instanceof Error ? error.message : 'Response reviewer failed.']
    };
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}
