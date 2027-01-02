import { useEffect, useState } from 'react';
import { ArrowUpRight, Check, ChevronDown, Info, Radio } from 'lucide-react';
import { parseSchedule, scheduleIsFresh, shownVersion, slotOutcome } from './momentums.ts';
import type { MomentumSchedule, MomentumSlot } from './momentums.ts';
import './momentums.css';

const localTime = (unix: number) => new Date(unix * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const compact = (s: string) => `${s.slice(0, 10)}…${s.slice(-6)}`;
const resultLabels = { produced: 'Produced', different: 'Different producer', missed: 'No momentum', awaiting: 'Awaiting observation', scheduled: 'Projected' };

export function MomentumWatch({ api }: { api: string }) {
  const [data, setData] = useState<MomentumSchedule | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(Date.now() / 1000);
  const [view, setView] = useState<'upcoming' | 'recent'>('upcoming');
  const [expanded, setExpanded] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  useEffect(() => {
    const timer = setInterval(() => { if (document.visibilityState === 'visible') setNow(Date.now() / 1000); }, 1000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    setData(null); setError(''); setLoading(!!api);
    if (!api) return;
    let stopped = false, timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    async function refresh() {
      if (stopped) return;
      if (document.visibilityState === 'visible') {
        try {
          const response = await fetch(`${api.replace(/\/$/, '')}/api/v1/momentums`, { credentials: 'omit', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]) });
          if (response.status === 404) throw new Error('Upcoming momentums aren’t available from this discovery service yet.');
          if (!response.ok && response.status !== 503) throw new Error('The momentum feed is temporarily unavailable.');
          const reader = response.body?.getReader();
          if (!reader) throw new Error('The momentum feed returned an empty response.');
          const decoder = new TextDecoder();
          let raw = '', bytes = 0;
          try {
            while (true) {
              const { value, done } = await reader.read();
              if (done) break;
              bytes += value.byteLength;
              if (bytes > 500000) throw new Error('The momentum feed returned too much data.');
              raw += decoder.decode(value, { stream: true });
            }
            raw += decoder.decode();
          } finally { await reader.cancel(); }
          const snapshot = parseSchedule(JSON.parse(raw));
          if (!stopped) { setData(snapshot); setError(snapshot.status === 'unavailable' ? 'The public node could not provide a fresh schedule. Retrying automatically.' : ''); }
        } catch (e) {
          if (!stopped) setError(e instanceof Error ? e.message : 'Unable to read the momentum feed.');
        } finally { if (!stopped) setLoading(false); }
      }
      if (!stopped) timer = setTimeout(refresh, 10000);
    }
    void refresh();
    return () => { stopped = true; controller.abort(); clearTimeout(timer); };
  }, [api]);
  const fresh = !!data && !error && scheduleIsFresh(data, now);
  const upcoming = data?.slots.filter(s => s.startsAt > now).sort((a, b) => a.startsAt - b.startsAt) ?? [];
  const recent = data?.slots.filter(s => s.startsAt <= now).sort((a, b) => b.startsAt - a.startsAt) ?? [];
  const next = upcoming[0];
  const chosen = data?.slots.find(s => s.startsAt === selected) ?? next;
  const slots = view === 'upcoming' ? upcoming : recent;
  const rows = expanded ? slots : slots.slice(0, 6);
  const mismatches = (data?.checked ?? 0) - (data?.matched ?? 0);
  const software = (slot: MomentumSlot) => shownVersion(slot.software, now);
  // Without operator-configured peer links every version is unknown, so show none.
  const linked = !!data?.slots.some(software);
  const describe = (slot: MomentumSlot, separator: string) => [slot.pillar, localTime(slot.startsAt), software(slot)].filter(Boolean).join(separator);
  return <section className="section" id="momentums" aria-labelledby="momentum-title">
    <div className="panel-heading"><div><h2 id="momentum-title">Momentum watch</h2><p>Who’s scheduled next, and how recent slots turned out.</p></div><span className={`badge ${fresh ? 'live' : ''}`}>{fresh ? 'RPC projection' : loading ? 'Connecting' : 'Waiting for fresh data'}</span></div>
    {!data?.slots.length ? <div className="empty ink"><Radio size={24} /><h3>{loading ? 'Reading the production schedule…' : 'The next producer will appear here'}</h3><p>{error || (api ? 'The service is gathering recent momentums and pillar weights. This view updates automatically.' : 'Connect a discovery API in Connection settings to see upcoming momentums.')}</p><span>Live observations only. No simulated schedule.</span></div> : <>
      <div className="momentum-card ink">
      <div className="momentum-hero">
        <div className="next-producer"><div className="hero-label">{fresh && next ? 'Next scheduled pillar' : 'Last available projection'}</div><h3>{next?.pillar ?? 'Schedule has elapsed'}</h3><div className="next-meta">{next && software(next) && <span className="momentum-version known">{software(next)}</span>}{next && <span>{localTime(next.startsAt)} <small>local time</small></span>}</div>{next && <code title={next.producer}>{compact(next.producer)}</code>}</div>
        <div className="slot-countdown"><span>{fresh && next ? 'Slot starts in' : 'Countdown paused'}</span><strong>{fresh && next ? <>{Math.max(0, Math.ceil(next.startsAt - now)).toString().padStart(2, '0')}<small>s</small></> : '—'}</strong><div className="slot-progress" role="progressbar" aria-label="Time until next slot" aria-valuemin={0} aria-valuemax={10} aria-valuenow={fresh && next ? Math.min(10, Math.max(0, next.startsAt - now)) : 0}><i style={{ width: `${fresh && next ? Math.min(100, Math.max(0, (next.startsAt - now) * 10)) : 0}%` }} /></div></div>
        <div className="schedule-facts"><span>Latest observed momentum<b>{data.frontier?.height.toLocaleString() ?? '—'}</b></span><span>Recent election replay<b className={mismatches ? 'mismatch' : ''}>{data.matched} / {data.checked} match</b></span><span>Projection horizon<b>{fresh && upcoming.length ? `${Math.ceil((upcoming.at(-1)!.startsAt + 10 - now) / 60)} min · ${upcoming.length} slots` : 'Awaiting fresh data'}</b></span></div>
      </div>
      {!fresh && <div className="schedule-alert banner warning" role="status"><Info size={16} /><p>{error || 'This feed is stale. The countdown is paused; displayed observations are historical.'}</p></div>}
      <div className="slot-tape-label"><b>Next {Math.min(30, upcoming.length)} slots</b><span>10 seconds per slot. Select one to inspect.</span></div>
      <div className="slot-tape" aria-label="Upcoming momentum slots">{upcoming.slice(0, 30).map((slot, i) => <button key={slot.startsAt} className={`${i === 0 ? 'first' : ''} ${chosen?.startsAt === slot.startsAt ? 'selected' : ''} ${software(slot) ? 'known' : ''}`} onClick={() => setSelected(slot.startsAt)} aria-pressed={chosen?.startsAt === slot.startsAt} aria-label={describe(slot, ', ')} title={describe(slot, ' · ')}><i /><span>{i === 0 ? 'Next' : i % 5 === 0 ? `+${i * 10}s` : ''}</span></button>)}</div>
      {chosen && <div className="slot-inspector"><span><b>{chosen.pillar}</b> <code>{compact(chosen.producer)}</code></span><span>{localTime(chosen.startsAt)} · round {chosen.round.toLocaleString()} / slot {chosen.index}</span>{software(chosen) && <><span className="momentum-version known">{software(chosen)}</span><small>Configured peer link · {chosen.software.evidence} · observed {new Date(chosen.software.observedAt!).toLocaleString()}{(chosen.software.reportedVersions?.length ?? 0) > 1 ? ' · multiple version reports' : ''}</small></>}</div>}
      </div>
      <div className="momentum-list-heading"><div className="tabs" role="group" aria-label="Momentum view"><button className={view === 'upcoming' ? 'active' : ''} aria-pressed={view === 'upcoming'} onClick={() => { setView('upcoming'); setExpanded(false); }}>Upcoming</button><button className={view === 'recent' ? 'active' : ''} aria-pressed={view === 'recent'} onClick={() => { setView('recent'); setExpanded(false); }}>Recent outcomes</button></div><span>Times shown in your timezone</span></div>
      <div className="table-card ink"><div className="table-scroll"><table className="momentum-table"><thead><tr><th>Slot time</th><th>Expected pillar</th>{linked && <th>go-zenon version</th>}<th>Result</th></tr></thead><tbody>{rows.map(slot => { const outcome = slotOutcome(slot, data, now); return <tr key={slot.startsAt}><td><time dateTime={new Date(slot.startsAt * 1000).toISOString()}>{localTime(slot.startsAt)}</time></td><td><button className="pillar-inspect" onClick={() => setSelected(slot.startsAt)}>{slot.pillar}<ArrowUpRight size={12} /></button></td>{linked && <td><span className={`momentum-version ${software(slot) ? 'known' : ''}`}>{software(slot) ?? 'Unknown'}</span></td>}<td><span className={`slot-outcome ${outcome}`}>{outcome === 'produced' && <Check size={12} />}{resultLabels[outcome]}{slot.observed && <small>#{slot.observed.height.toLocaleString()}{outcome === 'different' ? ` · ${compact(slot.observed.producer)}` : ''}</small>}</span></td></tr>; })}</tbody></table>{!rows.length && <p className="empty">No {view === 'upcoming' ? 'upcoming slots remain in this snapshot' : 'recent slots are available'}.</p>}</div>
      {slots.length > 6 && <button className="schedule-expand" onClick={() => setExpanded(!expanded)}>{expanded ? 'Show fewer slots' : `Show all ${slots.length} slots`}<ChevronDown size={14} style={{ transform: expanded ? 'rotate(180deg)' : undefined }} /></button>}
      </div>
    </>}
    <p className="section-note">Scheduled slots are projections, not guaranteed momentums.{linked && ' Versions come from peer links the operator configured; other pillars stay unknown.'} Receiving a momentum from an IP identifies a relay, not necessarily its producer. <a href={`${import.meta.env.BASE_URL}guide/`}>How to read this data <ArrowUpRight size={12} /></a></p>
    {data?.generatedAt && <div className="source-line"><span>Checked {new Date(data.generatedAt).toLocaleTimeString()} · refreshes every 10s</span><span title={data.source}>Source: {(() => { try { return new URL(data.source).hostname; } catch { return 'Public RPC'; } })()}</span></div>}
  </section>;
}
