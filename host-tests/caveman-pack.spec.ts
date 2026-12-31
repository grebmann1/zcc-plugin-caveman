import { join } from 'node:path';
import { test, expect } from '../fixtures/app.js';
import { addProject } from '../fixtures/aida-p2.js';
import { withCatalog } from './install.js';

test.use({
  initialConfig: { sponsorPromptDismissed: true },
  launchEnv: async ({ home }, use) => withCatalog(home, env => use({ ...env, ZCC_FAKE_PROVIDER: '1' }), true),
});

test('reviewing a pack offers Caveman from the approved catalog and keeps the Project off after installation', async ({ app, home }) => {
  test.setTimeout(120_000);
  const win = app.window;
  const projectId = await addProject(win, join(home, 'pack-project'));
  await expect.poll(() => win.evaluate(async () =>
    (await (await fetch('/api/v1/plugin-packs')).json()).some((p: { pack: { id: string } }) => p.pack.id === 'essentials')
  ), { timeout: 45_000 }).toBe(true);
  await win.evaluate(() => {
    history.pushState({}, '', '/extensions/plugins/browse');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  await win.getByTestId('plugin-pack-essentials').getByRole('button', { name: 'Review pack', exact: true }).click();
  const review = win.getByRole('dialog', { name: 'Review Essentials', exact: true });
  const choice = review.getByRole('checkbox', { name: 'Include Caveman' });
  await expect(choice).toBeChecked();
  await expect(review.getByTestId('plugin-pack-member-caveman')).toContainText('caveman.git');
  await choice.uncheck();
  const install = review.getByRole('button', { name: 'Install selected plugins', exact: true });
  await expect(review.getByRole('button', { name: 'Save pack', exact: true })).toBeDisabled();
  await choice.check();
  await install.click();
  await expect(review.getByRole('button', { name: 'Done', exact: true })).toBeEnabled({ timeout: 45_000 });
  expect(await win.evaluate(id => window.cc.pluginApps.callRpc('caveman', 'project', { op: 'stats', projectId: id }), projectId))
    .toMatchObject({ mode: 'off', measured: 0 });
});
