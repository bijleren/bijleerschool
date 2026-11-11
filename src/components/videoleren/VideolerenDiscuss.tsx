import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Eye, EyeOff, Maximize2, Minimize2, Shuffle } from 'lucide-react';
import { Answer, type AnswerFile } from './VideolerenAnswers';

// Klasbespreking: answers shown anonymously ("Leerling 3") so they can be projected in class.
// Clicking the label reveals the name; the order is shuffled so the position gives nothing away.

type Data = Record<string, unknown>;
interface Row { student_id: string; werkvorm: string; data: Data }
interface Student { id: string; first_name: string; last_name: string | null }

const VRAAGWOORDEN = ['Wie?', 'Wat?', 'Waar?', 'Wanneer?', 'Waarom?', 'Hoe?', 'Hoeveel?'];

const isBlank = (v: unknown): boolean => v == null || v === '' || v === false
  || (Array.isArray(v) ? v.every(isBlank) : typeof v === 'object' ? Object.values(v as object).every(isBlank) : false);

function shuffled<T>(a: T[]): T[] {
  const b = [...a];
  for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; }
  return b;
}

function NameTag({ n, name, shown, onToggle }: { n: number; name: string; shown: boolean; onToggle: () => void }) {
  return (
    <button onClick={onToggle} title={shown ? 'Naam verbergen' : 'Klik om de naam te tonen'}
      className={`inline-flex items-center gap-2 rounded-full px-3 py-1 font-heading font-bold border transition ${shown ? 'bg-ink text-white border-ink' : 'bg-white text-ink border-line hover:border-brand'}`}>
      {shown ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
      {shown ? name : `Leerling ${n}`}
    </button>
  );
}

export function VideolerenDiscuss({ letters, names, rows, students, files, words }: {
  letters: string[]; names: Record<string, string>; rows: Row[]; students: Student[]; files: Map<string, AnswerFile>; words: string[];
}) {
  const withData = (l: string) => rows.filter(r => r.werkvorm === l && !isBlank(r.data) && students.some(s => s.id === r.student_id));
  const usable = letters.filter(l => withData(l).length);
  const [wv, setWv] = useState('');
  const active = usable.includes(wv) ? wv : usable.includes('J') ? 'J' : usable[0] || '';
  const [mode, setMode] = useState<'alles' | 'een' | 'vraag'>('alles');
  const [seed, setSeed] = useState(0);
  const [shown, setShown] = useState<Set<string>>(new Set());
  const [at, setAt] = useState(0);
  const [full, setFull] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  // New order (and all names hidden again) per werkvorm or on "Andere volgorde".
  const order = useMemo(() => shuffled(withData(active)), [active, seed, rows]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setShown(new Set()); setAt(0); }, [active, seed]);
  useEffect(() => { if (mode === 'vraag' && active !== 'J') setMode('alles'); }, [active, mode]);

  useEffect(() => {
    const on = () => setFull(document.fullscreenElement === box.current);
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);
  useEffect(() => {
    if (mode !== 'een') return;
    const key = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') setAt(i => Math.min(order.length - 1, i + 1));
      if (e.key === 'ArrowLeft') setAt(i => Math.max(0, i - 1));
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [mode, order.length]);

  const studentName = (id: string) => { const s = students.find(x => x.id === id); return s ? `${s.first_name} ${s.last_name || ''}`.trim() : '?'; };
  const toggle = (id: string) => setShown(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allShown = order.length > 0 && order.every(r => shown.has(r.student_id));

  if (!usable.length) return <p className="text-gray-500 py-6 text-center bg-white border border-line rounded-2xl">Nog geen antwoorden om te bespreken.</p>;

  const card = (r: Row, i: number) => (
    <div key={r.student_id} className="bg-white border border-line rounded-2xl p-5 shadow-sm space-y-3">
      <NameTag n={i + 1} name={studentName(r.student_id)} shown={shown.has(r.student_id)} onToggle={() => toggle(r.student_id)} />
      <div className="text-lg leading-relaxed"><Answer wv={active} data={r.data} files={files} words={words} /></div>
    </div>
  );

  return (
    <div ref={box} className={`space-y-4 ${full ? 'bg-cream p-8 overflow-auto' : ''}`}>
      <div className="flex flex-wrap gap-2">
        {usable.map(l => (
          <button key={l} onClick={() => setWv(l)} className={`px-3 py-1 rounded-full text-sm font-semibold border ${active === l ? 'bg-ink text-white border-ink' : 'bg-white text-gray-600 border-line'}`}>
            {l} · {names[l]} <span className={active === l ? 'text-white/70' : 'text-gray-400'}>({withData(l).length})</span>
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-xl border border-line bg-white p-1">
          {([['alles', 'Allemaal'], ['een', 'Eén per keer'], ...(active === 'J' ? [['vraag', 'Per vraagwoord']] : [])] as [typeof mode, string][]).map(([m, label]) => (
            <button key={m} onClick={() => setMode(m)} className={`px-3 py-1.5 rounded-lg text-sm font-semibold ${mode === m ? 'bg-brand text-white' : 'text-gray-600'}`}>{label}</button>
          ))}
        </div>
        <button onClick={() => setSeed(x => x + 1)} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-line bg-white text-sm font-semibold text-gray-700"><Shuffle className="w-4 h-4" />Andere volgorde</button>
        <button onClick={() => setShown(allShown ? new Set() : new Set(order.map(r => r.student_id)))} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-line bg-white text-sm font-semibold text-gray-700">
          {allShown ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}{allShown ? 'Alle namen verbergen' : 'Alle namen tonen'}
        </button>
        <button onClick={() => (full ? document.exitFullscreen() : box.current?.requestFullscreen())} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-line bg-white text-sm font-semibold text-gray-700">
          {full ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}{full ? 'Volledig scherm sluiten' : 'Volledig scherm'}
        </button>
      </div>
      {!full && <p className="text-sm text-gray-500">De namen zijn verborgen en de volgorde is willekeurig, zodat je de antwoorden in de klas kan tonen en samen bespreken. Klik op "Leerling …" om de naam te zien.</p>}

      {mode === 'alles' && <div className="grid gap-4">{order.map(card)}</div>}

      {mode === 'een' && order[at] && (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <button disabled={at === 0} onClick={() => setAt(i => i - 1)} className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-line bg-white font-semibold disabled:opacity-40"><ChevronLeft className="w-5 h-5" />Vorige</button>
            <span className="text-gray-500 tabular-nums">{at + 1} van {order.length}</span>
            <button disabled={at >= order.length - 1} onClick={() => setAt(i => i + 1)} className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-line bg-white font-semibold disabled:opacity-40">Volgende<ChevronRight className="w-5 h-5" /></button>
          </div>
          <div className="text-xl">{card(order[at], at)}</div>
        </div>
      )}

      {mode === 'vraag' && (
        <div className="grid gap-4">
          {VRAAGWOORDEN.map(q => {
            const ans = order.map((r, i) => ({ r, i, lines: String(r.data[q] ?? '').split('\n').map(x => x.trim()).filter(Boolean) })).filter(x => x.lines.length);
            return (
              <div key={q} className="bg-white border border-line rounded-2xl p-5 shadow-sm">
                <h3 className="font-heading font-bold text-2xl text-ink mb-2">{q}</h3>
                {ans.length === 0 ? <p className="text-gray-400">Nog geen antwoorden.</p> : (
                  <ul className="space-y-2">
                    {ans.map(({ r, i, lines }) => (
                      <li key={r.student_id} className="flex flex-wrap items-start gap-3 text-lg">
                        <NameTag n={i + 1} name={studentName(r.student_id)} shown={shown.has(r.student_id)} onToggle={() => toggle(r.student_id)} />
                        <span className="pt-1">{lines.join(' · ')}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
