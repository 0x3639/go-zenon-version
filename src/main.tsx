import { createRoot } from 'react-dom/client';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { ArrowDownToLine, ArrowRight, ArrowUpRight, Check, ChevronLeft, ChevronRight, CircleHelp, Copy, ExternalLink, Github, Menu, Moon, Network, Radio, RefreshCw, Search, Settings2, ShieldCheck, Sun, X } from 'lucide-react';
import { DEFAULT_SEEDS, compareVersions, mergeSnapshots, parseSnapshot, scanNetwork, toCsv, validateSeed } from './network.ts';
import type { NodeRecord, Snapshot } from './network.ts';
import { classifySeeds, matchesSeedFilter, SEED_LABELS } from './seeds.ts';
import type { SeedFilter, SeedRole } from './seeds.ts';
import { connectionStatus, CONNECTION_LABELS, groupByIP, toIPCsv } from './reachability.ts';
import type { ConnectionStatus } from './reachability.ts';
import { isDiscoveryOnly, versionSummary, scopePeersByVersion, MIN_PEER_VERSION } from './network-summary.ts';
import { GO_ZENON_SEEDS, GO_ZENON_SEED_SOURCE } from './go-zenon-seeds.ts';
import './style.css';
import { MomentumWatch } from './MomentumWatch.tsx';
import PillarProduction from './PillarProduction.tsx';

// Checked on ink panels for contrast and color-vision separation. Assigned newest
// version first and never reused: any further versions share one gray.
const VERSION_COLORS = ['--fp-zen-8', '--fp-quasar-6', '--fp-plasma-6', '--fp-amber-7'];
const versionColor = (version: string | null, versions: string[]) => version && version !== 'Unknown' ? `var(${VERSION_COLORS[versions.indexOf(version)] ?? '--fp-silica-10'})` : 'var(--fp-silica-7)';
const STORAGE = 'zenon-observatory-settings';
// index.html and the guide read this key before first paint.
const MODE_STORAGE = 'zenon-observatory-mode';
const evidence: Record<NodeRecord['evidence'], string> = { p2p: 'P2P handshake', rpc: 'Direct RPC', peer: 'Peer advertised', discovery: 'Neighbor discovered' };
function readSettings(): { api?: string; seeds?: string[] } {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE) ?? '{}');
    return { api: typeof saved?.api === 'string' ? saved.api : undefined,
      seeds: Array.isArray(saved?.seeds) && saved.seeds.length > 0 && saved.seeds.length <= 8 && saved.seeds.every((s: unknown) => typeof s === 'string') ? saved.seeds : undefined };
  } catch { return {}; }
}
function ago(date: string) {
  const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(date)) / 1000));
  if (seconds < 60) return 'just now'; if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`; return `${Math.floor(seconds / 86400)}d ago`;
}
function host(endpoint: string) { try { return new URL(endpoint).hostname; } catch { return endpoint; } }
function short(id: string) { return `${id.slice(0, 8)}…${id.slice(-6)}`; }
function Logo({ small = false }: { small?: boolean }) {
  return <img className={`logo ${small ? 'small' : ''}`} src={`${import.meta.env.BASE_URL}logo.svg`} alt="" aria-hidden="true" width={small ? 24 : 40} height={small ? 24 : 40} />;
}
function Modal({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current; d?.showModal(); return () => d?.close(); }, []);
  return <dialog className="ink" ref={ref} onCancel={close} onClick={e => { if (e.target === ref.current) close(); }}>
    <div className="dialog-top"><h2>{title}</h2><button className="icon-button" onClick={close} aria-label="Close dialog"><X size={20} /></button></div>{children}
  </dialog>;
}

function SeedBadges({ roles }: { roles: SeedRole[] }) {
  if (!roles.length) return null;
  return <span className="seed-badges">{roles.map(role => <span key={role} className={`seed-badge ${role}`}>{SEED_LABELS[role]}</span>)}</span>;
}

function Constellation({ nodes, sources, versions, select }: { nodes: NodeRecord[]; sources: Snapshot['sources']; versions: string[]; select: (n: NodeRecord) => void }) {
  const visible = useMemo(() => [...nodes].sort((a, b) => a.id.localeCompare(b.id)).slice(0, 140), [nodes]);
  const peerIds = new Set(nodes.map(n => n.id));
  const seeds = sources.filter(s => s.status === 'ok' && s.nodeId && peerIds.has(s.nodeId) && /^https:|^wss:/.test(s.endpoint)).slice(0, 3);
  const positions = visible.map((node, i) => {
    const angle = i * 2.399963, radius = 70 + Math.sqrt(i / Math.max(visible.length, 1)) * 185;
    return { node, x: 390 + Math.cos(angle) * radius * 1.25, y: 184 + Math.sin(angle) * radius * .58,
      color: versionColor(node.version, versions) };
  });
  return <div className="constellation">
    <svg viewBox="0 0 780 370" role="img" aria-label={`Peer constellation showing ${visible.length} observed nodes. Lines connect peers to the seed that reported them; positions are illustrative.`}>
      {[90, 165, 245, 325].map(r => <ellipse key={r} cx="390" cy="184" rx={r} ry={r * .49} className="orbit" />)}
      {positions.flatMap(p => seeds.map((seed, i) => p.node.sources.includes(seed.endpoint) && p.node.id !== seed.nodeId ?
        <line key={`${p.node.id}-${i}`} x1={390 + (i - (seeds.length - 1) / 2) * 65} y1={184 + (i % 2 ? 26 : -12)} x2={p.x} y2={p.y} className="map-link" /> : null))}
      {positions.map(p => <g key={p.node.id} className="map-node" onClick={() => select(p.node)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(p.node); } }} tabIndex={0} role="button" aria-label={`${p.node.ip}, ${p.node.version ?? 'unknown version'}`}>
        <title>{p.node.ip} · {p.node.version ?? 'Unknown version'}</title><circle cx={p.x} cy={p.y} r={13} fill="transparent" /><circle cx={p.x} cy={p.y} className="map-peer" style={{ fill: p.color }} />
      </g>)}
      {seeds.map((seed, i) => <g key={seed.endpoint} transform={`translate(${390 + (i - (seeds.length - 1) / 2) * 65},${184 + (i % 2 ? 26 : -12)})`}><title>{host(seed.endpoint)}</title><circle r="15" className="map-seed" /><circle r="5" className="map-seed-core" /></g>)}
      {!nodes.length && <text x="390" y="190" textAnchor="middle" fontSize="13">No reported peers in this view</text>}
    </svg>
    <div className="map-caption"><span><i className="seed-key" /> RPC seed</span><span><i className="dot" /> Observed peer, colored by version</span><span className="map-note">Topology, not geography{nodes.length > 140 ? ' · first 140 nodes' : ''}</span></div>
  </div>;
}

// Where the donut segments start, leaving a thin gap so neighbors stay distinct.
function VersionDonut({ counts, total, versions }: { counts: [string, number][]; total: number; versions: string[] }) {
  const gap = counts.length > 1 ? .5 : 0;
  let start = 0;
  return <svg className="donut" viewBox="0 0 120 120" role="img" aria-label={counts.map(([v, n]) => `${v}: ${n} nodes`).join(', ') || 'No observations'}>
    {!counts.length && <circle cx="60" cy="60" r="52" className="donut-track" />}
    {counts.map(([v, n]) => {
      const share = n / Math.max(total, 1) * 100, from = start; start += share;
      return <circle key={v} cx="60" cy="60" r="52" pathLength={100} strokeDasharray={`${Math.max(share - gap, .4)} 100`} strokeDashoffset={-from} style={{ stroke: versionColor(v, versions) }}><title>{v}: {n} ({Math.round(share)}%)</title></circle>;
    })}
  </svg>;
}

function ModeToggle() {
  const system = useMemo(() => matchMedia('(prefers-color-scheme: dark)'), []);
  const [saved, setSaved] = useState(document.documentElement.dataset.mode);
  const [systemDark, setSystemDark] = useState(system.matches);
  useEffect(() => {
    const follow = () => setSystemDark(system.matches);
    system.addEventListener('change', follow);
    return () => system.removeEventListener('change', follow);
  }, [system]);
  const dark = saved ? saved === 'dark' : systemDark, label = dark ? 'Use light mode' : 'Use dark mode';
  function toggle() {
    const next = dark ? 'light' : 'dark';
    document.documentElement.dataset.mode = next; setSaved(next);
    try { localStorage.setItem(MODE_STORAGE, next); } catch { /* The choice still applies to this visit. */ }
  }
  return <button onClick={toggle} aria-label={label} title={label}>{dark ? <Sun size={18} /> : <Moon size={18} />}</button>;
}

const NAV = [['overview', 'Overview'], ['momentums', 'Momentums'], ['peers', 'Peer explorer'], ['pillars', 'Pillars']];
function TopBar({ about }: { about: () => void }) {
  const [open, setOpen] = useState(false);
  const [section, setSection] = useState('overview');
  useEffect(() => {
    // The section crossing a line just below the top bar is the current one.
    const spy = new IntersectionObserver(entries => {
      for (const entry of entries) if (entry.isIntersecting) setSection((entry.target as HTMLElement).dataset.nav ?? entry.target.id);
    }, { rootMargin: '-18% 0px -81% 0px' });
    document.querySelectorAll('[data-nav], #momentums, #peers, #pillars').forEach(el => spy.observe(el));
    return () => spy.disconnect();
  }, []);
  useEffect(() => {
    if (!open) return;
    const close = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [open]);
  return <header className="topbar ink">
    <a className="brand" href="#overview"><Logo small /><span>Zenon<span className="brand-sub">Observatory</span></span></a>
    <nav id="main-nav" className={open ? 'open' : ''} aria-label="Main navigation">
      {NAV.map(([id, label]) => <a key={id} href={`#${id}`} aria-current={section === id ? 'true' : undefined} onClick={() => setOpen(false)}>{label}</a>)}
      <button onClick={() => { setOpen(false); about(); }}>How it works</button>
    </nav>
    <div className="topbar-actions">
      <ModeToggle />
      <a href="https://github.com/0x3639/go-zenon-version" target="_blank" rel="noreferrer" aria-label="View source on GitHub" title="View source on GitHub"><Github size={18} /></a>
      <button className="menu-toggle" aria-label="Menu" aria-expanded={open} aria-controls="main-nav" onClick={() => setOpen(!open)}>{open ? <X size={18} /> : <Menu size={18} />}</button>
    </div>
  </header>;
}

function App() {
  const savedSettings = useMemo(readSettings, []);
  const [api, setApi] = useState<string>(savedSettings.api ?? import.meta.env.VITE_DISCOVERY_API_URL ?? '');
  const [seeds, setSeeds] = useState<string[]>(savedSettings.seeds ?? DEFAULT_SEEDS);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('Loading the latest network snapshot…');
  const [problem, setProblem] = useState(false);
  const [origin, setOrigin] = useState('Connecting');
  const [modal, setModal] = useState<'settings' | 'about' | 'sources' | null>(null);
  const [selected, setSelected] = useState<NodeRecord | null>(null);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [proof, setProof] = useState('reported');
  const [seedFilter, setSeedFilter] = useState<SeedFilter>('all');
  const [connectionFilter, setConnectionFilter] = useState<ConnectionStatus | 'all'>('all');
  const [sort, setSort] = useState('version');
  const [page, setPage] = useState(0);
  const [draftApi, setDraftApi] = useState(api);
  const [draftSeeds, setDraftSeeds] = useState(seeds.join('\n'));
  const [settingsError, setSettingsError] = useState('');
  const [copied, setCopied] = useState(false);
  const [, setClock] = useState(0);
  const controller = useRef<AbortController | null>(null);
  const current = useRef<Snapshot | null>(null);
  const busyRef = useRef(false);
  const apply = (s: Snapshot) => { current.current = s; setSnapshot(s); };

  async function refresh(recursive = false, apiUrl = api, seedUrls = seeds) {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setProblem(false);
    const control = new AbortController(); controller.current = control;
    try {
      if (apiUrl) {
        setMessage('Reading the discovery service…');
        const url = `${apiUrl.replace(/\/$/, '')}/api/v1/network`;
        const response = await fetch(url, { signal: AbortSignal.any([control.signal, AbortSignal.timeout(12000)]), credentials: 'omit' });
        if (!response.ok) throw new Error(response.status === 503 ? 'The discovery service is warming up. Try again shortly.' : `Discovery service returned HTTP ${response.status}.`);
        const data = parseSnapshot(await response.json()); apply(data); setOrigin('Discovery API');
        setMessage(`Discovery snapshot updated ${ago(data.generatedAt)}. ${data.scanning ? "The service is actively discovering peers." : data.limited ? "The scan budget was reached; later rounds continue exploring." : "The latest discovery round is complete."}`);
      } else {
        const base = current.current;
        setMessage(recursive ? 'Discovering reachable secure endpoints…' : 'Reading peer lists from your public seeds…');
        const result = await scanNetwork({ seeds: seedUrls, mode: 'browser', recursive, signal: control.signal,
          maxEndpoints: 80, budgetMs: 45000, onProgress: progress => {
            apply(mergeSnapshots(base, progress));
            setMessage(`${progress.nodes.length} peers observed · ${progress.sources.length} endpoints checked`);
          } });
        if (!result.sources.some(s => s.status === 'ok')) throw new Error('Public seeds could not be reached. Showing the last available snapshot.');
        apply(mergeSnapshots(base, result)); setOrigin('Browser + snapshot');
        setMessage(control.signal.aborted ? 'Scan stopped. Observations collected so far are shown.' : recursive ? `Scan finished${result.limited ? ' at its time or endpoint limit' : ''}. Nodes with private RPC need the discovery service.` : 'Public seed observations refreshed. Connect the discovery API for broader P2P coverage.');
      }
    } catch (error) {
      setProblem(true); setMessage(error instanceof Error ? error.message : 'Unable to refresh the network.');
    } finally { busyRef.current = false; setBusy(false); controller.current = null; }
  }
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const response = await fetch(`${import.meta.env.BASE_URL}data/network.json`, { signal: AbortSignal.timeout(8000) });
        if (response.ok) { const s = parseSnapshot(await response.json()); if (active) { apply(s); setOrigin('Saved snapshot'); } }
      } catch { /* Live connections can still work without a bundled snapshot. */ }
      if (active) await refresh();
    })();
    return () => { active = false; controller.current?.abort(); };
  }, []);
  useEffect(() => {
    if (!api) return;
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void refresh(); }, 60000);
    return () => clearInterval(timer);
  }, [api, seeds]);
  useEffect(() => { setPage(0); }, [search, filter, proof, seedFilter, connectionFilter, sort]);
  useEffect(() => { const timer = setInterval(() => setClock(t => t + 1), 60000); return () => clearInterval(timer); }, []);

  const peerScope = useMemo(() => scopePeersByVersion(snapshot?.nodes ?? []), [snapshot]);
  const allNodes = peerScope.visible;
  const nodes = useMemo(() => allNodes.filter(n => !isDiscoveryOnly(n)), [allNodes]);
  const candidates = allNodes.filter(isDiscoveryOnly);
  function showCandidates() { setProof('discovery'); setFilter('all'); setSearch(''); setSeedFilter('all'); setConnectionFilter('all'); document.getElementById('peers')?.scrollIntoView({ behavior: 'smooth' }); }
  const seedRoles = useMemo(() => classifySeeds(snapshot?.nodes ?? [], snapshot?.sources ?? [], seeds), [snapshot, seeds]);
  const bootstrapCount = allNodes.filter(n => seedRoles.get(n.id)?.includes('bootstrap')).length;
  const rpcSeedCount = allNodes.filter(n => seedRoles.get(n.id)?.includes('rpc')).length;
  const seedCount = allNodes.filter(n => seedRoles.get(n.id)?.length).length;
  const counts = useMemo(() => {
    const map = new Map<string, number>(); nodes.forEach(n => map.set(n.version ?? 'Unknown', (map.get(n.version ?? 'Unknown') ?? 0) + 1));
    return [...map.entries()].sort((a, b) => a[0] === 'Unknown' ? 1 : b[0] === 'Unknown' ? -1 : compareVersions(b[0], a[0]));
  }, [nodes]);
  const versions = counts.filter(([v]) => v !== 'Unknown').map(([v]) => v);
  const adoption = versionSummary(nodes, snapshot?.release ?? null, snapshot?.prerelease ?? null);
  const latest = adoption.target;
  const direct = nodes.filter(n => connectionStatus(n) === 'confirmed').length;
  const uniqueIPs = useMemo(() => groupByIP(nodes), [nodes]);
  const filtered = allNodes.filter(n => (filter === 'all' || (n.version ?? 'Unknown') === filter) && (proof === 'all' || (proof === 'reported' ? !isDiscoveryOnly(n) : n.evidence === proof)) && matchesSeedFilter(seedRoles.get(n.id) ?? [], seedFilter) && (connectionFilter === 'all' || connectionStatus(n) === connectionFilter) && `${n.ip} ${n.id} ${n.version ?? ''} ${n.name}`.toLowerCase().includes(search.toLowerCase())).sort((a, b) => sort === 'address' ? a.ip.localeCompare(b.ip, undefined, { numeric: true }) : sort === 'recent' ? b.lastSeen.localeCompare(a.lastSeen) : a.version && b.version ? compareVersions(b.version, a.version) || a.ip.localeCompare(b.ip) : a.version ? -1 : b.version ? 1 : a.ip.localeCompare(b.ip));
  const pages = Math.max(1, Math.ceil(filtered.length / 10));
  const actualPage = Math.min(page, pages - 1);
  const rows = filtered.slice(actualPage * 10, actualPage * 10 + 10);
  const latestObservation = nodes.reduce((value, n) => n.lastSeen > value ? n.lastSeen : value, '');
  const stale = latestObservation && Date.now() - Date.parse(latestObservation) > 30 * 60 * 1000;
  function exportCsv(ips = false) {
    const url = URL.createObjectURL(new Blob([ips ? toIPCsv(filtered) : toCsv(filtered, new Map([...seedRoles].map(([id, roles]) => [id, roles.map(role => SEED_LABELS[role])])))], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a'); link.href = url; link.download = `zenon-${ips ? 'ips' : 'peers'}-${new Date().toISOString().slice(0, 10)}.csv`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function saveSettings() {
    try {
      const next = draftApi.trim().replace(/\/$/, '');
      if (next) { const url = new URL(next); if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) || url.username || url.password || url.search || url.hash) throw new Error('Enter a public HTTPS API base URL, such as https://discovery.example.com.'); }
      const nextSeeds = [...new Set(draftSeeds.split(/\s+/).filter(Boolean).map(validateSeed))];
      if (!nextSeeds.length || nextSeeds.length > 8) throw new Error('Enter between 1 and 8 seed URLs.');
      try { localStorage.setItem(STORAGE, JSON.stringify({ api: next, seeds: nextSeeds })); } catch { /* Session-only settings still work. */ }
      setApi(next); setSeeds(nextSeeds); setModal(null); void refresh(false, next, nextSeeds);
    } catch (error) { setSettingsError(error instanceof Error ? error.message : 'Check the settings.'); }
  }
  return <>
    <TopBar about={() => setModal('about')} />
    <main id="overview">
      <div data-nav="overview">
      <div className="heading-row"><div><div className="title-line"><h1>Every peer. A clearer picture.</h1><span className="badge">Alphanet</span></div><p className="intro">Explore the nodes powering Zenon. See what’s running across the network.</p></div>
        <div className="heading-actions"><button className="icon-button" aria-label="Connection settings" disabled={busy} onClick={() => { setDraftApi(api); setDraftSeeds(seeds.join('\n')); setSettingsError(''); setModal('settings'); }}><Settings2 size={18} /></button><button className="primary" onClick={() => busy ? controller.current?.abort() : void refresh(!api)}><RefreshCw size={16} className={busy ? 'spin' : ''} />{busy ? 'Stop refresh' : api ? 'Refresh network' : 'Scan network'}</button></div>
      </div>
      <div className="status-line">
        <span className={`connection ${problem || stale ? 'warn' : ''}`}><i className="dot" />{busy ? 'Connecting to the network' : origin}</span>
        <span>{api && origin === 'Discovery API' ? snapshot?.scanning ? 'Discovery in progress, results update automatically' : 'UDP discovery and TCP version handshakes' : 'Seed observations and a saved snapshot. Connect the API for P2P discovery.'}</span>
        <span>{latestObservation ? `Last observed ${ago(latestObservation)}` : 'Waiting for first observation'}</span>
        {snapshot?.pillarCount != null && <span title={`Pillar registry checked ${snapshot.pillarCountCheckedAt ? new Date(snapshot.pillarCountCheckedAt).toLocaleString() : 'at last scan'}`}><span><b>{snapshot.pillarCount}</b> registered pillars</span><button className="plain-icon" aria-label="Why pillar and peer counts differ" onClick={() => setModal('about')}><CircleHelp size={14} /></button></span>}
        <button className="text-button" onClick={() => setModal('sources')}>{seeds.length} RPC seeds <ArrowUpRight size={14} /></button>
      </div>
      <div className={`notice ${problem ? 'banner warning' : ''}`} role="status"><Radio size={16} className={busy ? 'pulse' : ''} /><span>{message}</span><button className="text-button" onClick={() => setModal('about')}>About coverage</button></div>
      </div>
      <MomentumWatch api={api} />
      <section className="section" aria-labelledby="stats-title" data-nav="overview">
        <div className="panel-heading"><div><h2 id="stats-title">Network statistics</h2><p>Peers with version, peer-list, or RPC evidence.</p></div></div>
        <div className="stats">
          <article className="stat ink"><div className="stat-label">Reported peers</div><div className="stat-number">{snapshot ? nodes.length : '—'}</div><p>Unique peers on {uniqueIPs.length} public IPs. Partial network view.</p></article>
          <article className="stat ink"><div className="stat-label">Versions in the wild</div><div className="stat-number">{snapshot ? versions.length : '—'}</div><p>{nodes.filter(n => !n.version).length} reported peers have an unknown version</p></article>
          <article className="stat ink"><div className="stat-label">{adoption.kind === 'published' ? 'Published release adoption' : 'Highest observed version'}</div><div className="stat-number">{adoption.percent ?? '—'}<span className="percent">%</span><span className="version-pill">{latest ?? 'Pending'}</span></div><div className="adoption-track"><span style={{ width: `${adoption.percent ?? 0}%` }} /></div><p>{adoption.count} of {adoption.denominator} peers with a known version</p>{adoption.prerelease && <p>Pre-release {adoption.prerelease.version}: {adoption.prerelease.count} {adoption.prerelease.count === 1 ? 'peer' : 'peers'}</p>}</article>
          <article className="stat ink"><div className="stat-label">P2P handshakes</div><div className="stat-number">{snapshot ? direct : '—'}</div><p>Confirmed peers on {uniqueIPs.filter(ip => ip.confirmed > 0).length} unique IPs, by latest recorded result</p></article>
        </div>
        <div className="coverage">
          <div className="version-scope surface" role="note" aria-label="Peer version scope"><span><b>Peer version scope: {MIN_PEER_VERSION} and newer</b>{snapshot && <> · {peerScope.hidden.length} older-version {peerScope.hidden.length === 1 ? 'peer' : 'peers'} hidden</>}</span><p>Counts, charts, the explorer, and exports exclude older advertised versions. Unknown versions remain unclassified. Version alone does not verify which chain a peer follows.</p></div>
          <div className="discovery-summary surface"><p><b>{nodes.length} reported peers</b> have RPC, peer-list, or P2P software-name evidence. <b>{candidates.length} discovery-only candidates</b> are separate; referrals do not establish a successful connection. Peers behind NAT can still appear through peer reports.</p><button className="text-link" disabled={!candidates.length} onClick={showCandidates}>View discovery candidates <ArrowRight size={14} /></button></div>
          {snapshot?.crawl && <div className="crawl-progress surface" aria-label="Discovery queue progress"><b>Discovery queue</b>{snapshot.crawl.capped && <span className="queue-warning">Candidate limit reached</span>}
            <dl><div><dt>Known endpoints</dt><dd>{snapshot.crawl.candidates}</dd></div><div><dt>Checked at least once</dt><dd>{snapshot.crawl.attempted}</dd></div><div><dt>Queued for this pass</dt><dd>{snapshot.crawl.pending}</dd></div><div><dt>Completed passes</dt><dd>{snapshot.crawl.completedPasses}</dd></div></dl>
            <p>{snapshot.crawl.pending ? 'Remaining peers stay queued across batches and restarts.' : 'Every known endpoint has been attempted. Discovery and retries continue.'} An unsuccessful handshake can mean NAT, a firewall, or a peer declining the connection. Queue totals include all collector endpoints, including versions hidden from this page.</p></div>}
          {snapshot?.release && <p className="release-source">GitHub published release: <a href={snapshot.release.url} target="_blank" rel="noreferrer">{snapshot.release.version}</a> · checked {ago(snapshot.release.checkedAt)}.{snapshot.prerelease && <> Pre-release: <a href={snapshot.prerelease.url} target="_blank" rel="noreferrer">{snapshot.prerelease.version}</a> · checked {ago(snapshot.prerelease.checkedAt)}.</>}{adoption.kind === 'observed' && ' A newer version is advertised by peers; its release status is not verified by this feed.'} Percentages in the adoption card exclude unknown versions and discovery-only candidates.</p>}
        </div>
      </section>
      <section className="visuals section" aria-label="Peer constellation and version distribution" data-nav="overview">
        <article className="map-panel ink"><div className="panel-heading"><div><h2>Peer constellation</h2><p>Reported peers, excluding discovery-only candidates</p></div><span className="count-label">{nodes.length} nodes</span></div><Constellation nodes={nodes} sources={snapshot?.sources ?? []} versions={versions} select={setSelected} /></article>
        <article className="distribution ink"><div className="panel-heading"><div><h2>Version distribution</h2><p>Software across reported peers</p></div><button className="plain-icon" aria-label="About version observations" onClick={() => setModal('about')}><CircleHelp size={16} /></button></div><div className="donut-area"><VersionDonut counts={counts} total={nodes.length} versions={versions} /><div className="donut-center"><strong>{snapshot ? nodes.length : '—'}</strong><span>reported peers</span></div></div>
          <div className="legend">{counts.slice(0, 6).map(([v, n]) => <button key={v} className={filter === v ? 'chosen' : ''} aria-pressed={filter === v} onClick={() => { setProof('reported'); setFilter(filter === v ? 'all' : v); document.getElementById('peers')?.scrollIntoView({ behavior: 'smooth' }); }}><span><i className="dot" style={{ background: versionColor(v, versions) }} />{v}{v === latest && <small>{adoption.kind === 'published' ? 'published' : 'highest'}</small>}</span><span>{n}<b>{Math.round(n / nodes.length * 100)}%</b></span></button>)}{!counts.length && <p className="subtle">{snapshot ? 'No reported peers in this version scope.' : 'Distribution appears after the first response.'}</p>}</div>
        </article>
      </section>
      <section className="section" id="peers"><div className="panel-heading"><div className="table-title"><h2>Peer explorer</h2><span className="count-label">{filtered.length}</span><p>{nodes.length} reported · {candidates.length} discovery-only</p></div><div className="export-actions"><button className="secondary" disabled={!filtered.length} onClick={() => exportCsv()}><ArrowDownToLine size={15} /> Export CSV</button><button className="secondary" disabled={!filtered.length} onClick={() => exportCsv(true)}>Unique IPs</button></div></div>
        <div className="filters"><label className="search"><Search size={16} /><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search IP, public key, or version…" aria-label="Search peers" />{search && <button className="plain-icon" aria-label="Clear search" onClick={() => setSearch('')}><X size={15} /></button>}</label><select aria-label="Filter by version" value={filter} onChange={e => setFilter(e.target.value)}><option value="all">All versions</option>{counts.map(([v]) => <option key={v}>{v}</option>)}{candidates.length > 0 && !counts.some(([v]) => v === 'Unknown') && <option>Unknown</option>}</select><select aria-label="Filter by evidence" value={proof} onChange={e => setProof(e.target.value)}><option value="reported">Reported peers</option><option value="all">All in scope ({allNodes.length})</option>{Object.entries(evidence).map(([v, label]) => <option value={v} key={v}>{label}</option>)}</select><select aria-label="Filter by node role" value={seedFilter} onChange={e => setSeedFilter(e.target.value as SeedFilter)}><option value="all">All node roles</option><option value="seeds">Seed nodes ({seedCount})</option><option value="bootstrap">go-zenon seeds ({bootstrapCount})</option><option value="rpc">RPC seeds ({rpcSeedCount})</option><option value="other">Other peers ({nodes.length - seedCount})</option></select><select aria-label="Filter by P2P connection" value={connectionFilter} onChange={e => setConnectionFilter(e.target.value as ConnectionStatus | 'all')}><option value="all">All P2P results</option>{Object.entries(CONNECTION_LABELS).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select><select aria-label="Sort peers" value={sort} onChange={e => setSort(e.target.value)}><option value="version">Newest version first</option><option value="address">Address order</option><option value="recent">Recently seen first</option></select></div>
        <div className="seed-summary"><span><b>{bootstrapCount}</b> of {GO_ZENON_SEEDS.length} go-zenon seed identities observed</span><a className="text-link" href={GO_ZENON_SEED_SOURCE} target="_blank" rel="noreferrer">Upstream seed list <ExternalLink size={12} /></a></div>
        <div className="table-card ink"><div className="table-scroll"><table><thead><tr><th>Node address</th><th>go-zenon version</th><th>Observation</th><th>Last seen</th><th aria-label="Details" /></tr></thead><tbody>{rows.map(n => <tr key={n.id} onClick={() => { setSelected(n); setCopied(false); }}><td><span className="node-address"><span className="node-icon"><Network size={16} /></span><span><strong>{n.ip}</strong><code>{short(n.id)}</code><SeedBadges roles={seedRoles.get(n.id) ?? []} /></span></span></td><td><span className="table-version" style={{ '--version-color': versionColor(n.version, versions) } as CSSProperties}><i className="dot" />{n.version ?? 'Unknown'}</span>{n.reportedVersions.length > 1 && <span className="conflict" title="Sources reported different versions">mixed reports</span>}</td><td><span className={`evidence ${['p2p', 'rpc'].includes(n.evidence) ? 'direct' : ''}`}>{['p2p', 'rpc'].includes(n.evidence) ? <ShieldCheck size={13} /> : <Radio size={13} />}{evidence[n.evidence]}</span><span className={`peer-check ${connectionStatus(n)}`} title={n.handshake ? `${n.handshake.ip}:${n.handshake.port} · ${new Date(n.handshake.attemptedAt).toLocaleString()}${n.handshake.error ? ` · ${n.handshake.error}` : ''}` : 'No detailed attempt history in this snapshot'}>{CONNECTION_LABELS[connectionStatus(n)]}</span></td><td className="last-seen" title={new Date(n.lastSeen).toLocaleString()}>{ago(n.lastSeen)}</td><td><button className="plain-icon" aria-label={`View peer ${n.ip}`} onClick={e => { e.stopPropagation(); setSelected(n); setCopied(false); }}><ArrowUpRight size={17} /></button></td></tr>)}</tbody></table>{!rows.length && <div className="empty"><Search size={28} /><h3>{allNodes.length ? 'No peers match your filters' : peerScope.hidden.length ? 'No peers match the version scope' : 'Looking out across the network'}</h3><p>{allNodes.length ? 'Try another address, version, node role, or P2P result.' : peerScope.hidden.length ? `This snapshot contains only advertised versions below ${MIN_PEER_VERSION}. Discovery continues in the background.` : 'Observations will appear here as soon as a seed or discovery service responds.'}</p>{allNodes.length > 0 && <button className="secondary" onClick={() => { setSearch(''); setFilter('all'); setProof('reported'); setSeedFilter('all'); setConnectionFilter('all'); }}>Clear filters</button>}</div>}</div></div>
        <div className="pagination"><span>Showing <b>{filtered.length ? actualPage * 10 + 1 : 0}–{Math.min(actualPage * 10 + 10, filtered.length)}</b> of <b>{filtered.length}</b> peers</span><div><button className="icon-button" aria-label="Previous page" disabled={actualPage === 0} onClick={() => setPage(actualPage - 1)}><ChevronLeft size={17} /></button><span>{actualPage + 1} / {pages}</span><button className="icon-button" aria-label="Next page" disabled={actualPage >= pages - 1} onClick={() => setPage(actualPage + 1)}><ChevronRight size={17} /></button></div></div>
      </section>
      <PillarProduction key={api} api={api} />
      <div className="coverage-note"><CircleHelp size={16} /><p>A window into the network, not a complete census. Private, offline, or unreachable peers may be missing. Versions are self-reported.</p></div>
      <footer><span><Logo small /> Built for the Network of Momentum.</span><div><a href={`${import.meta.env.BASE_URL}guide/`}>Usage &amp; data guide</a><a href={`${import.meta.env.BASE_URL}llms.txt`}>LLM guide</a><a href={`${import.meta.env.BASE_URL}openapi.json`}>API</a><a href="https://github.com/zenon-network/go-zenon" target="_blank" rel="noreferrer">go-zenon <ArrowUpRight size={13} /></a></div></footer>
    </main>
    {modal === 'about' && <Modal title="A window into the network" close={() => setModal(null)}><div className="prose"><p>Zenon Observatory combines public seed reports with an optional peer discovery service. It counts unique public keys, so a node seen by several seeds appears once.</p><h3>Three ways to observe a version</h3><p><b>P2P handshake:</b> the Coolify service contacts the node’s TCP peer port (usually 35995), reads its advertised name, and disconnects. UDP neighbor discovery finds additional candidates.</p><p><b>Direct RPC:</b> a public node returns its own version through <code>stats.processInfo</code>.</p><p><b>Peer advertised:</b> a public seed reports the name a connected peer advertised. This often includes a version, even when that peer’s RPC is private.</p><h3>Direct connection checks</h3><p>Each discovered public endpoint enters a saved queue. The service attempts a TCP handshake and asks for UDP discovery neighbors, deduplicates the results, and continues until that queue is drained. A time limit pauses the work; the next batch resumes it. Later passes retry peers and explore more neighbors.</p><p><b>Handshake confirmed</b> means the latest recorded attempt completed directly. <b>Handshake unsuccessful</b> means it timed out or was declined; NAT, firewalls, and full connection slots can prevent inbound access. Advertised peers remain visible. Check timestamps rather than treating any result as a permanent online/offline status.</p><p>Unique IP exports group observed addresses while retaining all public keys. Several node identities can share one IP. A different address or port needs its own connection check.</p><h3>Which nodes are seeds?</h3><p><b>go-zenon seed:</b> its public key appears in the validator’s built-in <code>DefaultSeeders</code> list. <b>RPC seed:</b> it is one of the configured public RPC sources, identified by the endpoint’s own public key. A node can have both labels. Reporting a peer does not make that peer a seed.</p><p>Only observed identities enter the peer count. Unobserved entries in the seed list are not assumed to be online or offline.</p><h3>Peers and pillars are different counts</h3><p>The registered pillar count comes from <code>embedded.pillar.getAll</code>. A pillar is an on-chain registration; a peer is a network identity observed by this service. Nodes can be hidden or unreachable, and peer lists also include non-pillar nodes. These counts are not a coverage percentage.</p><h3>Peer version scope</h3><p>The peer dashboard hides advertised versions below {MIN_PEER_VERSION} from counts, charts, search results, and exports. Unknown versions remain unclassified. This is a display policy following the spork; software advertisements do not establish chain membership. The discovery queue still describes the full collector workload.</p><h3>What the numbers mean</h3><p>Reported peers have RPC, peer-list, or P2P software-name evidence, including unparseable versions and failed retries. Discovery-only candidates remain accessible in the explorer but are excluded from overview counts and charts. The adoption card uses only peers with known versions; a highest observed version is a self-report, not a verified release. The GitHub published release and its lookup time are shown separately, and so are peers running a newer pre-release.</p><p>Versions are self-reported, not an audit of the running binary. Unknown means a version could not be obtained. Timestamps belong to individual observations; older observations can remain visible for up to 24 hours in the discovery service.</p><p>The browser can query secure public APIs but cannot speak raw UDP or TCP. Without a discovery API, it combines the bundled snapshot with live seed observations. Browser scans also try secure RPC on discovered public addresses, which often fails because of TLS or browser restrictions.</p><p>Constellation lines show seed-reported connections. Node positions are illustrative. Full network coverage cannot be guaranteed.</p><a className="text-link" href="https://github.com/zenon-network/go-zenon/blob/master/rpc/api/stats.go" target="_blank" rel="noreferrer">Read the validator API <ExternalLink size={14} /></a></div></Modal>}
    {modal === 'settings' && <Modal title="Connect your observatory" close={() => setModal(null)}><div className="prose"><p>Connect the discovery service running on Coolify for deeper P2P coverage. Settings are saved in this browser.</p><label className="field-label" htmlFor="api-url">Discovery API base URL</label><input id="api-url" className="field" value={draftApi} onChange={e => setDraftApi(e.target.value)} placeholder="https://discovery.example.com" /><p className="field-hint">Leave blank to use public seeds and the bundled snapshot. The API must allow this site’s origin.</p><label className="field-label" htmlFor="seeds">Public RPC seeds</label><textarea id="seeds" className="field" rows={4} value={draftSeeds} onChange={e => setDraftSeeds(e.target.value)} /><p className="field-hint">One WSS or HTTPS endpoint per line. Seeds are used for browser scans; the server’s seeds are configured on Coolify.</p>{settingsError && <p className="form-error" role="alert">{settingsError}</p>}<button className="primary full" onClick={saveSettings}>Save & connect <ArrowRight size={16} /></button></div></Modal>}
    {modal === 'sources' && <Modal title="Discovery sources" close={() => setModal(null)}><div className="prose"><p>{api ? `Reading the discovery API at ${api}` : 'Using public seeds and the saved network snapshot.'}</p>{seeds.map(seed => { const s = snapshot?.sources.find(s => s.endpoint === seed); return <div className="source-item" key={seed}><div><strong>{host(seed)}</strong><code>{seed}</code></div><span className={`source-status ${s?.status === 'ok' ? 'success' : ''}`}>{s?.status === 'ok' ? `${s.peerCount} peers` : s ? 'Unavailable' : 'Pending'}</span></div>; })}<h3>go-zenon bootstrap seeds</h3><p>{bootstrapCount} of {GO_ZENON_SEEDS.length} listed seed identities are visible within the version scope. The service rotates through this list alongside discovered peers. Entries without observations are excluded from node totals.</p><a className="text-link" href={GO_ZENON_SEED_SOURCE} target="_blank" rel="noreferrer">View the validator’s seed list <ExternalLink size={14} /></a><p>{snapshot?.sources.filter(s => s.status === 'ok').length ?? 0} successful source requests. An unavailable RPC endpoint does not mean a peer is offline.</p><details><summary>View endpoint results ({snapshot?.sources.length ?? 0})</summary><div className="source-log">{snapshot?.sources.map(s => <div key={s.endpoint}><code>{s.endpoint}</code><span>{s.status === 'ok' ? `${s.peerCount} peers · ${ago(s.checkedAt)}` : s.error}</span></div>)}</div></details></div></Modal>}
    {selected && <Modal title="Peer details" close={() => setSelected(null)}><div className="prose"><div className="detail-hero"><span className="node-icon"><Network size={23} /></span><div><h3>{selected.ip}</h3><span>{selected.version ?? 'Version unknown'} · {evidence[selected.evidence]}</span><SeedBadges roles={seedRoles.get(selected.id) ?? []} /></div></div><label className="field-label">Public key</label><div className="key-block"><code>{selected.id}</code><button className="icon-button" aria-label="Copy public key" onClick={async () => { try { await navigator.clipboard.writeText(selected.id); setCopied(true); } catch { setCopied(false); } }}>{copied ? <Check size={16} /> : <Copy size={16} />}</button></div><dl><dt>P2P connection</dt><dd>{CONNECTION_LABELS[connectionStatus(selected)]}</dd>{selected.handshake && <><dt>Checked endpoint</dt><dd>{selected.handshake.ip}:{selected.handshake.port}</dd><dt>Last P2P attempt</dt><dd>{new Date(selected.handshake.attemptedAt).toLocaleString()}</dd><dt>Last P2P success</dt><dd>{selected.handshake.lastSuccessAt ? new Date(selected.handshake.lastSuccessAt).toLocaleString() : 'No successful handshake recorded'}</dd>{selected.handshake.error && <><dt>Attempt result</dt><dd>{selected.handshake.error}</dd></>}</>}{selected.lastDiscoveryAt && <><dt>Last UDP response</dt><dd>{new Date(selected.lastDiscoveryAt).toLocaleString()}</dd></>}<dt>Advertised name</dt><dd>{selected.name || 'Not reported'}</dd><dt>Last observed</dt><dd>{new Date(selected.lastSeen).toLocaleString()}</dd><dt>First observed</dt><dd>{new Date(selected.firstSeen).toLocaleString()}</dd><dt>Reported versions</dt><dd>{selected.reportedVersions.join(', ') || 'Unknown'}</dd>{selected.commit && <><dt>Reported commit</dt><dd><code>{selected.commit}</code></dd></>}</dl><h3>Seen through</h3><div className="source-log">{selected.sources.map(s => <code key={s}>{s}</code>)}</div></div></Modal>}
  </>;
}

createRoot(document.getElementById('root')!).render(<App />);
