import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
const discovery = 'https://tw7v2v7y9rjq7mle1isnlktq.172.245.238.165.sslip.io';
const observer = 'https://zsjo46q7s0qcmaklbmak7gfp.172.245.238.165.sslip.io';
const at = '2026-11-14T10:45:00Z';
const nodes = Array.from({ length: 166 }, (_, i) => {
  const version = i < 47 ? 'v0.0.10' : i < 59 ? 'v0.0.8' : i < 63 ? 'v0.0.9' : i === 63 ? 'v0.0.1' : null;
  return { id: (i + 1).toString(16).padStart(128, '0'), ip: `8.8.4.${i + 1}`, tcpPort: 35995,
    name: version ? `${version} znn-node` : '', version, evidence: i < 33 ? 'p2p' : i < 64 ? 'peer' : 'discovery',
    sources: [], rpcEndpoints: [], reportedVersions: version ? [version] : [], commit: null, firstSeen: at, lastSeen: at,
    handshake: { status: i < 33 ? 'confirmed' : 'failed', ip: `8.8.4.${i + 1}`, port: 35995, attemptedAt: at } };
});

test('post-spork scope excludes older peers from overview, explorer, seed markers and exports', async ({ page }, info) => {
  await page.clock.install({ time: new Date(at) });
  const snapshot = { schemaVersion: 1, mode: 'discovery', generatedAt: at, nodes, sources: [{ endpoint: 'wss://old-seed.example:35998', status: 'ok', nodeId: nodes[47].id, peerCount: 5, checkedAt: at }],
    release: { version: 'v0.0.9', tag: 'v0.0.9-alphanet', url: 'https://github.com/zenon-network/go-zenon/releases/tag/v0.0.9-alphanet', checkedAt: at } };
  await page.route('**/data/network.json', route => route.fulfill({ json: snapshot }));
  await page.route(`${discovery}/**`, route => route.request().url().endsWith('/network') ? route.fulfill({ json: snapshot }) : route.fulfill({ status: 503, body: '{}' }));
  await page.route(`${observer}/**`, route => route.fulfill({ status: 503, body: '{}' }));
  await page.goto('/');
  const stats = page.getByRole('region', { name: 'Network statistics' });
  await expect(stats.locator('.stat').nth(0)).toContainText('51');
  await expect(stats.locator('.stat').nth(2)).toContainText('Highest observed version');
  await expect(stats.locator('.stat').nth(2)).toContainText('92');
  await expect(stats.locator('.stat').nth(2)).toContainText('v0.0.10');
  await expect(stats.locator('.stat').nth(2)).toContainText('47 of 51 peers with a known version');
  await expect(page.locator('.release-source')).toContainText('GitHub published release: v0.0.9');
  await expect(page.locator('.discovery-summary')).toContainText('102 discovery-only candidates');
  await expect(page.getByRole('note', { name: 'Peer version scope' })).toContainText('v0.0.9 and newer · 13 older-version peers hidden');
  await expect(page.locator('.legend')).not.toContainText('v0.0.8');
  await expect(page.getByLabel('Filter by version').locator('option')).toHaveText(['All versions', 'v0.0.10', 'v0.0.9', 'Unknown']);
  await expect(page.locator('.constellation title').filter({ hasText: 'old-seed.example' })).toHaveCount(0);
  await expect(page.locator('#peers .count-label')).toHaveText('51');
  await expect(page.getByLabel('Filter by evidence')).toHaveValue('reported');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
  await page.screenshot({ path: `.qa/network-summary-${info.project.name}.png`, fullPage: true });
  await page.addStyleTag({ content: 'html { scroll-behavior: auto !important; }' });
  await stats.evaluate(el => el.scrollIntoView({ block: 'start' }));
  await page.screenshot({ path: `.qa/network-overview-${info.project.name}.png` });
  await page.getByRole('button', { name: 'View discovery candidates' }).click();
  await expect(page.locator('#peers .count-label')).toHaveText('102');
  await expect(page.locator('#peers .table-version').first()).toHaveText('Unknown');
  const versionLegend = page.locator('.legend').getByRole('button', { name: /v0\.0\.10/ });
  await versionLegend.click();
  await expect(page.getByLabel('Filter by evidence')).toHaveValue('reported');
  await expect(page.locator('#peers .count-label')).toHaveText('47');
  await expect(page.getByLabel('Filter by version')).toHaveValue('v0.0.10');
  await versionLegend.click();
  await expect(page.getByLabel('Filter by version')).toHaveValue('all');
  await expect(page.locator('#peers .count-label')).toHaveText('51');
  await page.getByLabel('Filter by evidence').selectOption('all');
  await expect(page.locator('#peers .count-label')).toHaveText('153');
  for (const button of ['Export CSV', 'Unique IPs']) {
    const pending = page.waitForEvent('download');
    await page.getByRole('button', { name: button, exact: true }).click();
    const downloaded = await pending;
    const csv = await readFile((await downloaded.path())!, 'utf8');
    expect(csv.split('\r\n')).toHaveLength(154);
    expect(csv).not.toContain('8.8.4.48');
    expect(csv).not.toContain('8.8.4.64');
    expect(csv).toContain('8.8.4.60');
    expect(csv).toContain('8.8.4.65');
    if (button === 'Export CSV') { expect(csv).not.toContain('v0.0.8'); expect(csv).not.toContain('"v0.0.1"'); }
  }
  await page.getByLabel('Search peers').fill('8.8.4.48');
  await expect(page.locator('#peers .count-label')).toHaveText('0');
  await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
  await expect(page.locator('#peers .count-label')).toHaveText('51');
  await page.getByLabel('Filter by evidence').selectOption('reported');
  await page.getByLabel('Filter by P2P connection').selectOption('failed');
  await expect(page.locator('#peers .count-label')).toHaveText('18');
});

test('a known pre-release is shown beside published-release adoption', async ({ page }, info) => {
  await page.clock.install({ time: new Date(at) });
  const peers = nodes.slice(0, 64).map((n, i) => i === 0 ? { ...n, name: 'v1.0.0-rc1 znn-node', version: 'v1.0.0-rc1', reportedVersions: ['v1.0.0-rc1'], evidence: 'rpc' } : n);
  const tag = (repository: string, version: string) => ({ version, tag: version, url: `https://github.com/zenon-network/${repository}/releases/tag/${version}`, checkedAt: at });
  const snapshot = { schemaVersion: 1, mode: 'discovery', generatedAt: at, nodes: peers, sources: [], release: tag('go-zenon-releases', 'v0.0.10'), prerelease: tag('go-zenon', 'v1.0.0-rc1') };
  await page.route('**/data/network.json', route => route.fulfill({ json: snapshot }));
  await page.route(`${discovery}/**`, route => route.request().url().endsWith('/network') ? route.fulfill({ json: snapshot }) : route.fulfill({ status: 503, body: '{}' }));
  await page.goto('/');
  const card = page.getByRole('region', { name: 'Network statistics' }).locator('.stat').nth(2);
  await expect(card).toContainText('Published release adoption');
  await expect(card.locator('.version-pill')).toHaveText('v0.0.10');
  await expect(card).toContainText('46 of 51 peers with a known version');
  await expect(card).toContainText('Pre-release v1.0.0-rc1: 1 peer');
  await expect(page.locator('.release-source')).toContainText('GitHub published release: v0.0.10 · checked just now. Pre-release: v1.0.0-rc1 · checked just now.');
  await expect(page.locator('.release-source')).not.toContainText('A newer version is advertised');
  await expect(page.locator('.release-source').getByRole('link', { name: 'v1.0.0-rc1' })).toHaveAttribute('href', 'https://github.com/zenon-network/go-zenon/releases/tag/v1.0.0-rc1');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
  await page.addStyleTag({ content: 'html { scroll-behavior: auto !important; }' });
  await page.getByRole('region', { name: 'Network statistics' }).evaluate(el => el.scrollIntoView({ block: 'start' }));
  await page.screenshot({ path: `.qa/prerelease-${info.project.name}.png` });
});

test('a saved snapshot containing only older versions explains its empty peer view', async ({ page }) => {
  await page.clock.install({ time: new Date(at) });
  const snapshot = { schemaVersion: 1, mode: 'discovery', generatedAt: at, nodes: [nodes[47]], sources: [], release: null };
  await page.route('**/data/network.json', route => route.fulfill({ json: snapshot }));
  await page.route(`${discovery}/**`, route => route.fulfill({ status: 503, body: '{}' }));
  await page.route(`${observer}/**`, route => route.fulfill({ status: 503, body: '{}' }));
  await page.goto('/');
  await expect(page.getByRole('note', { name: 'Peer version scope' })).toContainText('1 older-version peer hidden');
  await expect(page.getByRole('heading', { name: 'No peers match the version scope' })).toBeVisible();
  await expect(page.locator('.distribution')).toContainText('No reported peers in this version scope.');
  await expect(page.getByRole('button', { name: 'Export CSV', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Unique IPs', exact: true })).toBeDisabled();
});
