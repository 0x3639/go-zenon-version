import { compareVersions, parseVersion } from './network.ts';
import type { NodeRecord, Release } from './network.ts';

// Neighbor referrals have no software-name evidence. Keep RPC/peer/P2P reports,
// even when their version is unparseable or the latest connection attempt failed.
export const isDiscoveryOnly = (node: NodeRecord) => node.evidence === 'discovery';

// An explicit dashboard policy, not a claim about a peer's current chain.
export const MIN_PEER_VERSION = 'v0.0.9';
export function scopePeersByVersion(nodes: NodeRecord[]) {
  const visible: NodeRecord[] = [], hidden: NodeRecord[] = [];
  for (const node of nodes) {
    const reported = parseVersion(node.version);
    (reported !== null && compareVersions(reported, MIN_PEER_VERSION) < 0 ? hidden : visible).push(node);
  }
  return { visible, hidden };
}

// A pre-release on GitHub vouches for itself and for earlier pre-releases of the
// same version: once rc2 is out, peers still on rc1 are not an unknown version.
const core = (version: string) => version.match(/\d+\.\d+\.\d+/)?.[0];
const isKnownPrerelease = (version: string, prerelease: Release | null) => !!prerelease &&
  core(version) === core(prerelease.version) && compareVersions(version, prerelease.version) <= 0;

export function versionSummary(nodes: NodeRecord[], release: Release | null, prerelease: Release | null = null) {
  const known = nodes.filter(n => !isDiscoveryOnly(n) && n.version !== null);
  const running = (version: string) => known.filter(n => compareVersions(n.version!, version) === 0).length;
  const highest = known.map(n => n.version!).sort(compareVersions).at(-1);
  const newerObserved = !!highest && (!release || compareVersions(highest, release.version) > 0);
  // A few testers on a release candidate must not replace the adoption headline.
  const testing = newerObserved && release && isKnownPrerelease(highest, prerelease);
  const observed = newerObserved && !testing;
  const target = observed ? highest : release?.version;
  const count = target ? running(target) : 0;
  return { target, kind: release && !observed ? 'published' as const : 'observed' as const,
    count, denominator: known.length, percent: known.length ? Math.round(count / known.length * 100) : null,
    ...(testing ? { prerelease: { version: highest.split('+')[0], count: running(highest) } } : {}) };
}
