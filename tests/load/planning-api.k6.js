// k6 load test for the planning API: dashboard reads plus what-if scenarios.
// k6 run -e API_URL=https://<api> -e TOKEN=<entra access token> tests/load/planning-api.k6.js
// Without TOKEN it uses development headers (local API_AUTH_MODE=dev only).
// The API limits each caller (API_RATE_LIMIT_PER_MINUTE, default 120); raise it in the load-test environment.
import http from 'k6/http';
import { check, sleep } from 'k6';

const base = __ENV.API_URL || 'http://localhost:8090';
const team = __ENV.TEAM_ID || 'phoenix';
const auth = __ENV.TOKEN
  ? { Authorization: `Bearer ${__ENV.TOKEN}` }
  : { 'x-dev-user': 'k6', 'x-dev-roles': 'MANAGER' };

export const options = {
  scenarios: {
    dashboard: {
      executor: 'ramping-vus',
      startVUs: 1,
      stages: [
        { duration: '1m', target: Number(__ENV.VUS || 20) },
        { duration: '3m', target: Number(__ENV.VUS || 20) },
        { duration: '30s', target: 0 }
      ]
    }
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    'http_req_duration{endpoint:capacity}': ['p(95)<500'],
    'http_req_duration{endpoint:assessment}': ['p(95)<1500'],
    'http_req_duration{endpoint:scenario}': ['p(95)<2000'],
    checks: ['rate>0.99']
  }
};

export default function () {
  const read = (path, endpoint) => http.get(`${base}/v1/teams/${team}/${path}`, { headers: auth, tags: { endpoint } });

  check(read('capacity', 'capacity'), { 'capacity ok': (response) => response.status === 200 });
  check(read('assessment', 'assessment'), {
    'assessment has a verdict': (response) => response.status === 200 && Boolean(response.json('verdict'))
  });
  const scenario = http.post(
    `${base}/v1/teams/${team}/scenarios`,
    JSON.stringify({ operations: [{ kind: 'DEFER_WORK', workItemId: 'TASK-3' }] }),
    { headers: { ...auth, 'content-type': 'application/json' }, tags: { endpoint: 'scenario' } }
  );
  check(scenario, { 'scenario compared': (response) => response.status === 200 });
  sleep(1);
}
