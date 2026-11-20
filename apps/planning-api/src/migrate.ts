import '@planner/platform/load-env';
import { createPostgresPool, grantAppRoles, migrateUp } from '@planner/data';
import { loadConfig, log } from '@planner/platform';

// Container Apps job (and `npm run migrate -w @planner/planning-api`): apply schema migrations, then app-role grants.
const config = loadConfig();
if (config.store.kind !== 'postgres') {
  log('error', 'Migrations need DATA_STORE=postgres and DATABASE_URL.');
  process.exit(2);
}
const pool = createPostgresPool(config.store, 1);
try {
  const applied = await migrateUp(pool);
  log('info', 'migrations applied', { applied: applied.join(',') || 'none' });
  if (config.store.databaseAuth === 'entra' && config.store.appRoles.length) {
    await grantAppRoles(pool, config.store.appRoles);
    log('info', 'app roles granted', { roles: config.store.appRoles.join(',') });
  }
} finally {
  await pool.end();
}
