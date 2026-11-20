import { expect, test } from '@playwright/test';

test('overview shows the validated decision and navigation works', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText(/^Decision:/)).toBeVisible();
  await expect(page.getByText('485 h')).toBeVisible();
  await page.getByRole('link', { name: 'Scenarios' }).click();
  await page.getByLabel(/Work item id/).fill('TASK-3');
  await page.getByRole('button', { name: 'Compare with baseline' }).click();
  await expect(page.getByRole('table', { name: 'Scenario comparison' })).toContainText('2026-12-17');
});

test('dependency map renders the critical path', async ({ page }) => {
  await page.goto('/dependencies');
  await expect(page.getByText(/critical path: TASK-3/)).toBeVisible();
  await expect(page.locator('.react-flow__node').first()).toBeVisible();
});

test('assistant answers in the dashboard', async ({ page }) => {
  await page.goto('/assistant');
  await page.getByLabel(/Ask about delivery/).fill('Can we deliver by Nov 30?');
  await page.getByRole('button', { name: 'Ask' }).click();
  await expect(page.getByRole('log')).toContainText(/not feasible/i);
});
