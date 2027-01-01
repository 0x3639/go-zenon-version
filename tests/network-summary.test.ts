import test from 'node:test';
import assert from 'node:assert/strict';
import { isDiscoveryOnly, versionSummary, scopePeersByVersion, MIN_PEER_VERSION } from '../src/network-summary.ts';
import type { NodeRecord, Release } from '../src/network.ts';
const node = (version: string | null, evidence: NodeRecord['evidence'] = 'peer'): NodeRecord => ({
  id: 'a'.repeat(128), ip: '8.8.8.8', name: 'custom node', version, evidence,
  firstSeen: '2026-11-14T10:00:00Z', lastSeen: '2026-11-14T10:00:00Z',
  reportedVersions: version ? [version] : [], sources: [], rpcEndpoints: [], commit: null,
});
const release: Release = { version: 'v0.0.9', tag: 'v0.0.9-alphanet', url: 'https://github.com/zenon-network/go-zenon/releases/tag/v0.0.9-alphanet', checkedAt: '2026-11-14T10:00:00Z' };

test('referral growth does not inflate reported peers or dilute known-version adoption', () => {
  const nodes = [...Array.from({ length: 47 }, () => node('v0.0.10', 'p2p')),
    ...Array.from({ length: 12 }, () => node('v0.0.8')), ...Array.from({ length: 4 }, () => node('v0.0.9')),
    node('v0.0.1'), ...Array.from({ length: 102 }, () => node(null, 'discovery'))];
  assert.equal(nodes.length, 166); assert.equal(nodes.filter(n => !isDiscoveryOnly(n)).length, 64);
  assert.deepEqual(versionSummary(nodes, release), { target: 'v0.0.10', kind: 'observed', count: 47, denominator: 64, percent: 73 });
  assert.equal(release.version, 'v0.0.9');
});
test('unknown software reports and failed inbound checks remain reported peers', () => {
  for (const evidence of ['p2p', 'rpc', 'peer'] as const) {
    const n = node(null, evidence);
    n.handshake = { status: 'failed', ip: n.ip, port: 35995, attemptedAt: n.lastSeen };
    assert.equal(isDiscoveryOnly(n), false);
    assert.equal(versionSummary([n], release).percent, null);
  }
});
test('published release, no release, and empty observations have distinct truthful targets', () => {
  assert.deepEqual(versionSummary([node('v0.0.9'), node('v0.0.8'), node(null)], release),
    { target: 'v0.0.9', kind: 'published', count: 1, denominator: 2, percent: 50 });
  assert.equal(versionSummary([node('v0.0.8')], null).kind, 'observed');
  assert.equal(versionSummary([], null).target, undefined);
  assert.equal(versionSummary([], null).percent, null);
  assert.equal(versionSummary([node('v0.0.10-rc.2')], { ...release, version: 'v0.0.10' }).target, 'v0.0.10');
  assert.equal(versionSummary([node('v0.0.10+abc')], { ...release, version: 'v0.0.10' }).count, 1);
});

test('post-spork peer scope hides older software across evidence types and preserves unknowns', () => {
  const inputs = [node('v0.0.8', 'p2p'), node('v0.0.8-libznn', 'rpc'), node('v0.0.1'), node('v0.0.9-rc.1'),
    node('v0.0.9'), node('v0.0.9+build.1'), node('v0.0.10'), node('v0.1.0'), node('v1.0.0'), node(null, 'p2p'), node(null, 'discovery')];
  const scope = scopePeersByVersion(inputs);
  assert.equal(MIN_PEER_VERSION, 'v0.0.9');
  assert.deepEqual(scope.hidden.map(n => n.version), ['v0.0.8', 'v0.0.8-libznn', 'v0.0.1', 'v0.0.9-rc.1']);
  assert.deepEqual(scope.visible.map(n => n.version), ['v0.0.9', 'v0.0.9+build.1', 'v0.0.10', 'v0.1.0', 'v1.0.0', null, null]);
  assert.equal(inputs.length, 11); assert.equal(inputs[0].version, 'v0.0.8');
  assert.equal(versionSummary(scope.visible, { ...release, version: 'v0.0.10' }).denominator, 5);
});
test('the version scope follows the current advertised version and handles no retained peers', () => {
  const upgraded = { ...node('v0.0.10'), reportedVersions: ['v0.0.8', 'v0.0.10'] };
  assert.deepEqual(scopePeersByVersion([upgraded]).visible, [upgraded]);
  assert.deepEqual(scopePeersByVersion([node('v0.0.8')]).visible, []);
  assert.deepEqual(scopePeersByVersion([]), { visible: [], hidden: [] });
});
test('a known pre-release is counted beside published-release adoption, not in place of it', () => {
  const published: Release = { ...release, version: 'v0.0.10', tag: 'v0.0.10' };
  const rc = (version: string): Release => ({ ...release, version, tag: version });
  const nodes = [...Array.from({ length: 44 }, () => node('v0.0.10', 'p2p')), ...Array.from({ length: 7 }, () => node('v0.0.9')),
    node('v1.0.0-rc1', 'rpc'), node(null, 'p2p'), node(null, 'discovery')];
  const adoption = { target: 'v0.0.10', kind: 'published', count: 44, denominator: 52, percent: 85 };
  assert.deepEqual(versionSummary(nodes, published, rc('v1.0.0-rc1')), { ...adoption, prerelease: { version: 'v1.0.0-rc1', count: 1 } });
  // Publishing rc2 must not turn peers still on rc1 into an unknown newer version.
  assert.deepEqual(versionSummary(nodes, published, rc('v1.0.0-rc2')), { ...adoption, prerelease: { version: 'v1.0.0-rc1', count: 1 } });
  // GitHub can mark a version without a suffix as a pre-release.
  assert.deepEqual(versionSummary([node('v0.0.10'), node('v1.0.0')], published, rc('v1.0.0')),
    { target: 'v0.0.10', kind: 'published', count: 1, denominator: 2, percent: 50, prerelease: { version: 'v1.0.0', count: 1 } });
  // A missing "v" or build metadata doesn't make it a different version.
  for (const [reported, listed] of [['1.0.0-rc1', 'v1.0.0-rc1'], ['v1.0.0+dirty', 'v1.0.0']]) {
    const summary = versionSummary([node('v0.0.10'), node(reported)], published, rc(listed));
    assert.equal(summary.kind, 'published', reported); assert.equal(summary.prerelease?.count, 1, reported);
  }
  // The count ignores build metadata, so the label must too.
  for (const builds of [['v1.0.0-rc1', 'v1.0.0-rc1+dirty'], ['v1.0.0-rc1+dirty', 'v1.0.0-rc1']])
    assert.deepEqual(versionSummary(builds.map(v => node(v)), published, rc('v1.0.0-rc1')).prerelease, { version: 'v1.0.0-rc1', count: 2 });
  // Nobody runs it yet.
  assert.deepEqual(versionSummary([node('v0.0.10')], published, rc('v1.0.0-rc1')), { target: 'v0.0.10', kind: 'published', count: 1, denominator: 1, percent: 100 });
});
test('newer versions that are not a known pre-release still take the headline', () => {
  const published: Release = { ...release, version: 'v0.0.10', tag: 'v0.0.10' };
  const rc1: Release = { ...release, version: 'v1.0.0-rc1', tag: 'v1.0.0-rc1' };
  const observed = (version: string) => ({ target: version, kind: 'observed', count: 1, denominator: 2, percent: 50 });
  for (const version of ['v0.0.11', 'v0.0.11-fork', 'v1.0.0', 'v1.0.0-rc2', 'v1.1.0-rc1', 'v1.0.0-rc1.0.20270102030405-22b084988a1d'])
    assert.deepEqual(versionSummary([node('v0.0.10'), node(version)], published, rc1), observed(version), version);
  // Without a feed entry a release candidate is just a newer version.
  assert.deepEqual(versionSummary([node('v0.0.10'), node('v1.0.0-rc1')], published), observed('v1.0.0-rc1'));
  assert.deepEqual(versionSummary([node('v0.0.10'), node('v1.0.0-rc1')], null, rc1), observed('v1.0.0-rc1'));
});
