import React, { useEffect, useMemo, useState } from 'react';
import { ExternalLink, Printer } from 'lucide-react';
import { ArrowLeft, RefreshCw } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { Button } from '../ui/Button';
import type { VideoTask } from './VideolerenTab';
import { taskState } from './VideolerenTab';
import { Answer, type AnswerFile } from './VideolerenAnswers';
import { VideolerenFrame } from './VideolerenFrame';
import { VideolerenDiscuss } from './VideolerenDiscuss';

const WV: Record<string, string> = {
  A: 'Tekst inlezen', B: 'Moeilijke woorden', C: 'Voice-over', D: 'Woordenlijst', E: 'Dicteerfunctie',
  F: 'Tekst uittekenen', G: 'Screenshots', H: 'Interview', I: 'Tekstanalyse', J: 'Vraagwoorden',
  K: 'Synoniemen', L: 'Snellezen', M: 'Debat', N: 'Nieuwslezer',
};

interface ProgressRow { student_id: string; werkvorm: string; status: 'bezig' | 'klaar'; data: Record<string, unknown>; transcript_version: number | null; updated_at: string }
interface Student { id: string; first_name: string; last_name: string | null }
interface FileRow { id: string; student_id: string; werkvorm: string; kind: 'audio' | 'image' | 'sketch'; storage_path: string; size_bytes: number | null; created_at: string }

const fmtSize = (b: number | null) => b == null ? '' : b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} kB`;

// Same word numbering as the app (public/videoleren/app.html: getBlocks + tokenize).
const WORD_RE = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu;
function wordsOf(html: string): string[] {
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
  const root = doc.body.firstElementChild!;
  const texts: string[] = [];
  root.childNodes.forEach(n => {
    if (n.nodeType === 3) { if (n.textContent?.trim()) texts.push(n.textContent); return; }
    if (n.nodeType !== 1) return;
    const e = n as Element;
    if (e.tagName === 'UL' || e.tagName === 'OL') e.querySelectorAll('li').forEach(li => texts.push(li.textContent || ''));
    else texts.push(e.textContent || '');
  });
  return texts.filter(t => t.trim()).flatMap(t => t.match(WORD_RE) || []);
}

const CELL = {
  klaar: { label: '✓', cls: 'bg-green-100 text-green-700', name: 'Klaar' },
  bezig: { label: '◐', cls: 'bg-brand-tint text-brand-dark', name: 'Bezig' },
  niet: { label: '–', cls: 'bg-gray-100 text-gray-400', name: 'Niet gestart' },
} as const;

export function VideolerenProgress({ task, onBack }: { task: VideoTask; onBack: () => void }) {
  const [students, setStudents] = useState<Student[]>([]);
  const [rows, setRows] = useState<ProgressRow[]>([]);
  const [words, setWords] = useState<string[]>([]);
  const [version, setVersion] = useState<number>(1);
  const [tab, setTab] = useState<'overzicht' | 'antwoorden' | 'bespreken' | 'ingeleverd' | 'woorden'>('overzicht');
  const [wvSel, setWvSel] = useState<string>('');
  const [stuSel, setStuSel] = useState<string>('');
  const [printFor, setPrintFor] = useState<string[] | null>(null);
  const [files, setFiles] = useState<FileRow[]>([]);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [color, setColor] = useState<'blue' | 'green' | 'red'>('blue');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [loadedAt, setLoadedAt] = useState<Date | null>(null);
  const letters = useMemo(() => task.videoleren_task_werkvormen.map(w => w.werkvorm).sort(), [task]);

  useEffect(() => {
    (async () => {
      const groupIds = task.videoleren_assignments.filter(a => a.assignable_type === 'group').map(a => a.assignable_id);
      const directIds = task.videoleren_assignments.filter(a => a.assignable_type === 'student').map(a => a.assignable_id);
      const members = groupIds.length
        ? (await supabase.from('student_groups').select('student_id').in('group_id', groupIds).eq('is_active', true)).data || []
        : [];
      const ids = [...new Set([...directIds, ...members.map(m => m.student_id as string)])];
      const [s, p, t, f] = await Promise.all([
        ids.length ? supabase.from('students').select('id, first_name, last_name').in('id', ids).eq('is_active', true).order('first_name') : Promise.resolve({ data: [] }),
        supabase.from('videoleren_progress').select('student_id, werkvorm, status, data, transcript_version, updated_at').eq('task_id', task.id),
        supabase.from('videoleren_tasks').select('transcript_html, transcript_version').eq('id', task.id).single(),
        supabase.from('videoleren_files').select('id, student_id, werkvorm, kind, storage_path, size_bytes, created_at').eq('task_id', task.id).not('size_bytes', 'is', null).order('created_at'),
      ]);
      const fileRows = (f.data as FileRow[]) || [];
      setFiles(fileRows);
      // Teachers may read their school's files (storage policy), so signed links come straight from storage.
      if (fileRows.length) {
        const { data: signed } = await supabase.storage.from('videoleren-files').createSignedUrls(fileRows.map(x => x.storage_path), 3600);
        setUrls(Object.fromEntries((signed || []).filter(x => x.signedUrl).map(x => [x.path as string, x.signedUrl])));
      }
      setStudents((s.data as Student[]) || []);
      setRows((p.data as ProgressRow[]) || []);
      setWords(wordsOf(t.data?.transcript_html || ''));
      setVersion(t.data?.transcript_version || 1);
      setLoading(false);
      setRefreshing(false);
      setLoadedAt(new Date());
    })();
  }, [task, reloadKey]);

  const statusOf = (sid: string, l: string): keyof typeof CELL => {
    const r = rows.find(x => x.student_id === sid && x.werkvorm === l);
    return r ? r.status : 'niet';
  };

  const wordStats = useMemo(() => {
    const m = new Map<string, { word: string; blue: string[]; green: string[]; red: string[] }>();
    let stale = 0;
    for (const r of rows.filter(x => x.werkvorm === 'B')) {
      if (r.transcript_version && r.transcript_version !== version) stale++;
      const st = students.find(s => s.id === r.student_id);
      const marks = (r.data?.marks || {}) as Record<string, 'blue' | 'green' | 'red'>;
      for (const [i, c] of Object.entries(marks)) {
        const w = words[+i]?.toLowerCase();
        if (!w || !st) continue;
        if (!m.has(w)) m.set(w, { word: w, blue: [], green: [], red: [] });
        const e = m.get(w)!;
        if (!e[c].includes(st.first_name)) e[c].push(st.first_name);
      }
    }
    return { list: [...m.values()], stale };
  }, [rows, students, words, version]);

  const fileMap = useMemo(() => new Map<string, AnswerFile>(files.map(f => [f.id, { id: f.id, kind: f.kind, url: urls[f.storage_path] }])), [files, urls]);
  const startedIn = (l: string) => rows.filter(r => r.werkvorm === l).length;
  const activeWv = wvSel || letters.find(l => startedIn(l)) || letters[0] || '';

  const markers = rows.filter(r => r.werkvorm === 'B').length;
  const sorted = [...wordStats.list].filter(x => x[color].length).sort((a, b) => b[color].length - a[color].length);
  const done = (sid: string) => letters.filter(l => statusOf(sid, l) === 'klaar').length;

  if (printFor) return <VideolerenFrame mode="review" taskId={task.id} studentIds={printFor} onClose={() => setPrintFor(null)} />;

  return (
    <div className="max-w-6xl mx-auto space-y-5">
      <button onClick={onBack} className="text-brand font-semibold flex items-center gap-1"><ArrowLeft className="w-4 h-4" />Leervideo-taken</button>
      <div className="flex flex-wrap items-end gap-3 justify-between">
        <div>
          <h1 className="text-2xl font-heading font-bold text-ink">{task.title}</h1>
          <p className="text-gray-500 text-sm flex flex-wrap items-center gap-x-2">{students.length} leerlingen · deadline {task.deadline ? new Date(task.deadline).toLocaleString('nl-BE') : '—'} · {taskState(task)}
            <button onClick={() => { setRefreshing(true); setReloadKey(k => k + 1); }} disabled={refreshing} className="inline-flex items-center gap-1 text-brand font-semibold disabled:opacity-60" title="Laad de nieuwste antwoorden van de leerlingen">
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />Vernieuwen
            </button>
            {loadedAt && <span className="text-xs text-gray-400">bijgewerkt om {loadedAt.toLocaleTimeString('nl-BE', { hour: '2-digit', minute: '2-digit' })}</span>}
          </p>
        </div>
        <div className="inline-flex rounded-xl border border-line bg-white p-1">
          {(['overzicht', 'antwoorden', 'bespreken', 'ingeleverd', 'woorden'] as const).map(t => (
            <button key={t} onClick={() => setTab(t)} className={`px-3 py-1.5 rounded-lg text-sm font-semibold ${tab === t ? 'bg-brand text-white' : 'text-gray-600'}`}>
              {t === 'overzicht' ? 'Overzicht' : t === 'antwoorden' ? 'Antwoorden' : t === 'bespreken' ? 'Klasbespreking' : t === 'ingeleverd' ? 'Ingeleverd' : 'Moeilijke woorden'}
            </button>
          ))}
        </div>
      </div>

      {loading ? <p className="text-gray-500 py-10 text-center">Laden…</p> : tab === 'overzicht' ? (
        <div className="bg-white border border-line rounded-2xl p-4 shadow-sm overflow-x-auto">
          <div className="flex flex-wrap gap-4 text-sm text-gray-500 mb-3">
            {Object.values(CELL).map(c => <span key={c.name} className="flex items-center gap-1.5"><span className={`w-7 h-6 rounded-md grid place-items-center font-bold ${c.cls}`}>{c.label}</span>{c.name}</span>)}
          </div>
          <table className="w-full text-sm tabular-nums">
            <thead>
              <tr className="text-gray-500 text-xs">
                <th className="text-left py-2 pr-3">Leerling</th>
                <th className="text-left py-2 pr-3">Voortgang</th>
                {letters.map(l => <th key={l} className="py-2 px-1 text-center" title={WV[l]}><div className="font-bold text-gray-700">{l}</div><div className="font-normal">{WV[l]}</div></th>)}
              </tr>
            </thead>
            <tbody>
              {students.map(s => (
                <tr key={s.id} className="border-t border-gray-100">
                  <td className="py-1.5 pr-3 font-semibold whitespace-nowrap">{s.first_name} {s.last_name}
                    <button onClick={() => setPrintFor([s.id])} title="Werkblad met antwoorden" aria-label={`Werkblad met antwoorden van ${s.first_name}`} className="ml-2 align-middle text-gray-400 hover:text-brand"><Printer className="w-3.5 h-3.5 inline" /></button>
                  </td>
                  <td className="py-1.5 pr-3">
                    <div className="flex items-center gap-2">
                      <div className="w-24 h-1.5 rounded-full bg-gray-100 overflow-hidden"><div className="h-full bg-green-500" style={{ width: `${letters.length ? done(s.id) / letters.length * 100 : 0}%` }} /></div>
                      <span className="text-gray-500"><b className="text-gray-800">{done(s.id)}</b>/{letters.length}</span>
                    </div>
                  </td>
                  {letters.map(l => { const c = CELL[statusOf(s.id, l)]; return <td key={l} className="text-center py-1.5"><span title={c.name} className={`inline-grid place-items-center w-7 h-6 rounded-md font-bold ${c.cls}`}>{c.label}</span></td>; })}
                </tr>
              ))}
              {students.length === 0 && <tr><td colSpan={letters.length + 2} className="py-6 text-center text-gray-500">Deze taak is nog met niemand gedeeld.</td></tr>}
            </tbody>
            {students.length > 0 && (
              <tfoot>
                <tr className="border-t text-gray-500">
                  <td className="py-2">Klaar per onderdeel</td><td />
                  {letters.map(l => <td key={l} className="text-center"><b className="text-gray-800">{students.filter(s => statusOf(s.id, l) === 'klaar').length}</b>/{students.length}</td>)}
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      ) : tab === 'antwoorden' ? (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            {letters.map(l => (
              <button key={l} onClick={() => setWvSel(l)} className={`px-3 py-1 rounded-full text-sm font-semibold border ${activeWv === l ? 'bg-ink text-white border-ink' : 'bg-white text-gray-600 border-line'}`}>
                {l} · {WV[l]} <span className={activeWv === l ? 'text-white/70' : 'text-gray-400'}>({startedIn(l)})</span>
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select value={stuSel} onChange={e => setStuSel(e.target.value)} className="border border-line rounded-lg px-3 py-1.5 text-sm bg-white" aria-label="Leerling">
              <option value="">Alle leerlingen</option>
              {students.map(s => <option key={s.id} value={s.id}>{s.first_name} {s.last_name}</option>)}
            </select>
            {students.length > 0 && (
              <Button size="sm" variant="secondary" onClick={() => setPrintFor(stuSel ? [stuSel] : students.map(s => s.id))}>
                <Printer className="w-4 h-4 mr-1.5" />{stuSel ? 'Werkblad met antwoorden' : `Werkbladen met antwoorden (${students.length})`}
              </Button>
            )}
          </div>
          {students.filter(s => !stuSel || s.id === stuSel).map(st => {
            const r = rows.find(x => x.student_id === st.id && x.werkvorm === activeWv);
            return (
              <div key={st.id} className="bg-white border border-line rounded-2xl p-4 shadow-sm space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-heading font-bold text-ink flex items-center gap-2">{st.first_name} {st.last_name}
                    <button onClick={() => setPrintFor([st.id])} title="Werkblad met de antwoorden van deze leerling afdrukken of als pdf bewaren" className="text-gray-400 hover:text-brand"><Printer className="w-4 h-4" /></button>
                  </h3>
                  <span className="text-xs text-gray-500 flex items-center gap-2">
                    {r && r.transcript_version && r.transcript_version !== version && (activeWv === 'B' || activeWv === 'I') && <span className="text-amber-700">tekst sindsdien aangepast</span>}
                    <span className={`inline-grid place-items-center px-2 h-6 rounded-md font-bold ${CELL[r ? r.status : 'niet'].cls}`}>{CELL[r ? r.status : 'niet'].name}</span>
                    {r && new Date(r.updated_at).toLocaleString('nl-BE', { dateStyle: 'short', timeStyle: 'short' })}
                  </span>
                </div>
                {r ? <Answer wv={activeWv} data={r.data} files={fileMap} words={words} /> : <p className="text-sm text-gray-400">Nog niet aan begonnen.</p>}
              </div>
            );
          })}
          {students.length === 0 && <p className="text-gray-500 py-6 text-center bg-white border border-line rounded-2xl">Deze taak is nog met niemand gedeeld.</p>}
        </div>
      ) : tab === 'bespreken' ? (
        <VideolerenDiscuss letters={letters} names={WV} rows={rows} students={students} files={fileMap} words={words} />
      ) : tab === 'ingeleverd' ? (
        <div className="space-y-3">
          <p className="text-sm text-gray-500">Opnames, tekeningen en screenshots die leerlingen in de app maakten, en de links naar hun schermopnames (Voice-over en Nieuwslezer).</p>
          {students.map(st => {
            const mine = files.filter(x => x.student_id === st.id);
            const links = rows.filter(r => r.student_id === st.id && (r.werkvorm === 'C' || r.werkvorm === 'N') && typeof r.data?.link === 'string' && r.data.link);
            if (!mine.length && !links.length) return null;
            return (
              <div key={st.id} className="bg-white border border-line rounded-2xl p-4 shadow-sm space-y-3">
                <h3 className="font-heading font-bold text-ink">{st.first_name} {st.last_name}</h3>
                {links.map(r => (
                  <a key={r.werkvorm} href={String(r.data.link)} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 text-brand font-semibold break-all">
                    <ExternalLink className="w-4 h-4 flex-shrink-0" />{WV[r.werkvorm]}: schermopname openen
                  </a>
                ))}
                {mine.filter(x => x.kind === 'audio').map(x => (
                  <div key={x.id} className="flex flex-wrap items-center gap-3">
                    <span className="text-sm font-semibold w-36">{WV[x.werkvorm] || x.werkvorm}</span>
                    {urls[x.storage_path] ? <audio controls src={urls[x.storage_path]} className="max-w-full" /> : <span className="text-sm text-gray-500">niet beschikbaar</span>}
                    <span className="text-xs text-gray-500">{fmtSize(x.size_bytes)}</span>
                  </div>
                ))}
                {mine.some(x => x.kind !== 'audio') && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {mine.filter(x => x.kind !== 'audio').map(x => (
                      <a key={x.id} href={urls[x.storage_path]} target="_blank" rel="noopener noreferrer" className="block">
                        {urls[x.storage_path] && <img src={urls[x.storage_path]} alt={`${WV[x.werkvorm] || x.werkvorm} van ${st.first_name}`} className="w-full aspect-video object-cover rounded-lg border border-line bg-white" />}
                        <span className="text-xs text-gray-500">{WV[x.werkvorm] || x.werkvorm}</span>
                      </a>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
          {!files.length && !rows.some(r => (r.werkvorm === 'C' || r.werkvorm === 'N') && r.data?.link) && (
            <p className="text-gray-500 py-6 text-center bg-white border border-line rounded-2xl">Nog niets ingeleverd.</p>
          )}
          {files.length > 0 && <p className="text-xs text-gray-500">De bestanden die er nu staan: {fmtSize(files.reduce((n, x) => n + (x.size_bytes || 0), 0))}. Elke geüploade versie telt mee in het verbruik van je school, ook als ze later vervangen of verwijderd werd.</p>}
        </div>
      ) : (
        <div className="bg-white border border-line rounded-2xl p-4 shadow-sm space-y-3">
          <div className="flex flex-wrap gap-2">
            {([['blue', 'Blauw · begrijpen', 'bg-blue-500'], ['green', 'Groen · lezen', 'bg-green-500'], ['red', 'Rood · spellen', 'bg-red-500']] as const).map(([k, label, dot]) => (
              <button key={k} onClick={() => setColor(k)} className={`px-3 py-1 rounded-full text-sm font-semibold border flex items-center gap-2 ${color === k ? 'bg-ink text-white border-ink' : 'bg-white text-gray-600 border-line'}`}>
                <span className={`w-2.5 h-2.5 rounded-full ${dot}`} />{label}
              </button>
            ))}
          </div>
          <p className="text-sm text-gray-500">{markers} leerlingen markeerden woorden. Hoe vaker een woord gemarkeerd werd, hoe hoger het staat.</p>
          {wordStats.stale > 0 && <p className="text-sm text-amber-700 bg-amber-50 rounded-lg p-2">Let op: de tekst werd aangepast nadat {wordStats.stale} leerling(en) woorden markeerden. Hun markeringen kunnen verschoven zijn.</p>}
          {sorted.length === 0 ? <p className="text-gray-500 py-6 text-center">Nog geen woorden gemarkeerd in deze kleur.</p> : (
            <table className="w-full text-sm">
              <thead><tr className="text-gray-500 text-xs text-left"><th className="py-2">Woord</th><th>Aantal</th><th>Leerlingen</th></tr></thead>
              <tbody>
                {sorted.map(x => (
                  <tr key={x.word} className="border-t border-gray-100 align-top">
                    <td className="py-2 font-bold text-base">{x.word}</td>
                    <td className="py-2 tabular-nums"><b>{x[color].length}</b> <span className="text-gray-500">van {markers}</span></td>
                    <td className="py-2 text-gray-600">{x[color].join(', ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <Button size="sm" variant="secondary" onClick={() => navigator.clipboard?.writeText(sorted.slice(0, 10).map(x => x.word).join('\n'))}>Kopieer de top 10</Button>
        </div>
      )}
    </div>
  );
}
