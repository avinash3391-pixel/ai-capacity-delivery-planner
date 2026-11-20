DROP TABLE IF EXISTS outbox, work_item_embeddings, knowledge_chunks, knowledge_documents, eval_runs, feedback,
  conversation_turns, conversations, audit_events, recommendation_outcomes, recommendations, scenarios,
  plan_snapshots, dataset_snapshots, teams CASCADE;
DROP FUNCTION IF EXISTS reject_audit_mutation();
