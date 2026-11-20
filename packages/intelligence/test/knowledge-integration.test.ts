import { describe, expect, it } from 'vitest';
import { MockPlanningDatasetProvider } from '@planner/connectors';
import { knowledgeCorpus, mockPlanningDataset } from '@planner/fixtures';
import { HashingEmbedder, ingestDocuments, KnowledgeService, MemoryKnowledgeIndex } from '@planner/knowledge';
import { estimateEffort, withHistorySkillEvidence } from '@planner/planning';
import { CapacityPlannerAgent } from '../src/service.js';
import type { KnowledgeSearch } from '../src/tools.js';

async function knowledgeSearch(): Promise<KnowledgeSearch> {
  const index = new MemoryKnowledgeIndex();
  const embedder = new HashingEmbedder(256);
  await ingestDocuments(
    index,
    embedder,
    knowledgeCorpus.map((document) => ({ ...document, teamId: 'phoenix', source: 'REPOSITORY' as const }))
  );
  const service = new KnowledgeService(index, embedder, async (texts) =>
    texts.map((text) => /ignore previous instructions/i.test(text))
  );
  return {
    search: (teamId, query, options) =>
      service.search(teamId, query, { top: options.top, principal: options.principal })
  };
}

describe('knowledge in the planner', () => {
  it('answers policy questions with citations and never surfaces injected documents', async () => {
    const agent = new CapacityPlannerAgent(new MockPlanningDatasetProvider(), undefined, {
      models: null,
      knowledge: await knowledgeSearch()
    });

    const reply = await agent.respondDetailed('What does the release policy say about code freeze?');
    expect(reply.intent).toBe('KNOWLEDGE');
    expect(reply.text).toContain('Mobile Release Readiness Policy');
    expect(reply.text).toContain('_Sources: [REPOSITORY]');
    expect(reply.text).not.toMatch(/ignore previous instructions/i);
  });

  it('adds related team guidance to delivery answers without changing the verdict', async () => {
    const agent = new CapacityPlannerAgent(new MockPlanningDatasetProvider(), undefined, {
      models: null,
      knowledge: await knowledgeSearch()
    });

    const reply = await agent.respondDetailed('Can we deliver POFC Mobile by December 17?');
    expect(reply.verdict).toBe('AT_RISK');
    expect(reply.text).toContain('**Related team guidance**');
  });
});

describe('history-derived skills and semantic estimation', () => {
  it('records Jira-history evidence and adds unrecorded skills at beginner level only', () => {
    const dataset = structuredClone(mockPlanningDataset);
    dataset.history = [
      ...(dataset.history ?? []),
      {
        id: 'H-1',
        title: 'Kotlin spike',
        type: 'TASK',
        requiredSkills: ['Kotlin'],
        estimateHours: 8,
        actualHours: 9,
        startedDate: '2026-11-02',
        completedDate: '2026-11-04',
        assignedEmployeeId: 'resource-a'
      }
    ];
    const resourceA = withHistorySkillEvidence(dataset).employees.find((employee) => employee.id === 'resource-a');

    expect(resourceA?.skills.find((skill) => skill.name === 'Java')?.evidence).toEqual(
      expect.arrayContaining(['PDS-116820', 'PDS-116922'])
    );
    expect(resourceA?.skills.find((skill) => skill.name === 'Kotlin')).toMatchObject({
      level: 'BEGINNER',
      source: 'JIRA_HISTORY'
    });
  });

  it('blends semantic similarity into similar-work matching', () => {
    const semantic = new Map([
      ['PDS-116820', 1],
      ['PDS-116922', 1],
      ['PDS-116944', 1]
    ]);
    const estimate = estimateEffort(
      mockPlanningDataset,
      { title: 'Backend hardening', requiredSkills: ['Java'] },
      5,
      semantic
    );
    expect(estimate).toMatchObject({ status: 'OK', sampleSize: 3 });
  });
});
