const { test, expect } = require('@playwright/test');

test.use({ reducedMotion: 'reduce' });

test('restores a split and preserves the surviving pane when its neighbour closes', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#terminal-input')).toBeFocused();
  await page.getByRole('button', { name: 'Split pane' }).click();
  await expect(page.locator('#terminal-input-1')).toBeFocused();
  await page.reload();
  const second = page.locator('#terminal-input-1');
  await expect(second).toBeFocused();
  await second.fill('cd stack');
  await second.press('Enter');
  await expect(page.locator('#terminal-output-1 .executed-command').last()).toHaveText('cd stack');
  await page.getByRole('button', { name: 'Close pane' }).first().click();
  await expect(page.locator('.command-input')).toHaveCount(1);
  await second.fill('pwd');
  await second.press('Enter');
  await expect(page.locator('.history-entry').last()).toContainText('/home/tom/stack');
});

test('palette runs a command and history search restores it for editing', async ({ page }) => {
  await page.goto('/');
  const input = page.locator('#terminal-input');
  await expect(input).toBeFocused();
  await input.press('Control+k');
  const search = page.getByRole('combobox');
  await search.fill('dashboard');
  await search.press('Enter');
  await expect(page.locator('.infra-dashboard .infra-stats')).toBeVisible();
  await input.press('Control+r');
  await search.fill('dash');
  await search.press('Tab');
  await expect(input).toHaveValue('dashboard');
  await expect(input).toBeFocused();
});

test('offline launch serves the reading fallback rather than a stale interactive shell', async ({ page, context }) => {
  await page.goto('/');
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller)
      await new Promise(resolve => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }));
  });
  await context.setOffline(true);
  await page.goto('/?cmd=history');
  await expect(page.getByRole('heading', { name: /offline/i })).toBeVisible();
  await page.goto('/resume');
  await expect(page.locator('body')).toContainText('Tom Biddulph');
  await expect(page.locator('.command-input')).toHaveCount(0);
  await expect(page).not.toHaveTitle(/Offline/);
});

test('tabs isolate working directories and keyboard history', async ({ page }) => {
  await page.goto('/');
  const first = page.locator('#terminal-input');
  await expect(first).toBeFocused();
  await first.fill('cd projects');
  await first.press('Enter');
  await expect(page.locator('.executed-command').last()).toHaveText('cd projects');
  await page.locator('.new-tab').click();
  const second = page.locator('.command-input:visible');
  await expect(second).toBeFocused();
  await expect(second).not.toHaveId('terminal-input');
  await second.press('ArrowUp');
  await expect(second).toHaveValue('whoami');
  await second.fill('pwd');
  await second.press('Enter');
  await expect(page.locator('.terminal:visible .history-entry').last().locator('.output-line')).toHaveText('/home/tom');
});

test('project completion accepts a slug and keeps the simulation summary in scrollback', async ({ page }) => {
  await page.goto('/');
  const input = page.locator('#terminal-input');
  await expect(input).toBeFocused();
  await input.fill('demo otel');
  await input.press('Tab');
  await expect(input).toHaveValue('demo otel-tracing-demo ');
  await input.press('Enter');
  await page.getByLabel('Inject a transient failure').check();
  await page.getByRole('button', { name: 'Publish message' }).click();
  await expect(page.locator('.pg-log')).toContainText('awaiting retry');
  await page.getByRole('button', { name: 'Retry failed consumer' }).click();
  await expect(page.locator('.pg-log')).toContainText('retried and succeeded');
  await input.fill('whoami');
  await input.press('Enter');
  await expect(page.locator('.history-entry').last()).toContainText('whoami');
  await expect(page.locator('.terminal-log')).toContainText('Project simulation: otel-tracing-demo');
});
