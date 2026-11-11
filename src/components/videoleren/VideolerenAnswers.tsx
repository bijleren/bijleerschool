import React from 'react';
import { ExternalLink } from 'lucide-react';

// Shows what a student typed, drew or recorded in one werkvorm.
// Data shapes come from the werkvorm renderers in public/videoleren/app.html (WV_RENDER A–N).

type Data = Record<string, unknown>;
export interface AnswerFile { id: string; kind: 'audio' | 'image' | 'sketch'; url?: string }

const VRAAGWOORDEN = ['Wie?', 'Wat?', 'Waar?', 'Wanneer?', 'Waarom?', 'Hoe?', 'Hoeveel?'];
const WOORDSOORTEN: Record<string, string> = {
  zn: 'zelfstandig naamwoord', bn: 'bijvoeglijk naamwoord', ww: 'werkwoord', hww: 'hulpwerkwoord',
  vd: 'voltooid deelwoord', pv: 'persoonsvorm', lw: 'lidwoord', vnw: 'persoonlijk voornaamwoord',
  vz: 'voorzetsel', bw: 'bijwoord', telw: 'telwoord',
};
const C_STEPS: [string, string][] = [['url', 'Video geopend'], ['speed', 'Snelheid 0,75'], ['mute', 'Geluid uit'], ['oefen', 'Geoefend'], ['rec', 'Schermopname gestart'], ['in', 'Video ingesproken'], ['link', 'Link geplakt']];

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const has = (v: unknown) => str(v) !== '';
const isFile = (v: unknown) => typeof v === 'string' && v.startsWith('file:');
// Indexed slots (a0, a1 … / arg1, arg2 …) present in the data.
const slots = (d: Data, prefixes: string[], from = 0) => {
  const n = Object.keys(d).reduce((m, k) => {
    for (const p of prefixes) { const x = k.match(new RegExp(`^${p}(\\d+)$`)); if (x) m = Math.max(m, +x[1] + 1); }
    return m;
  }, from);
  return Array.from({ length: Math.max(0, n - from) }, (_, i) => i + from);
};

function Media({ v, files, alt }: { v: unknown; files: Map<string, AnswerFile>; alt: string }) {
  if (!isFile(v)) return null;
  const f = files.get((v as string).slice(5));
  if (!f?.url) return <span className="text-xs text-gray-400">bestand niet beschikbaar</span>;
  if (f.kind === 'audio') return <audio controls src={f.url} className="max-w-full" />;
  return <a href={f.url} target="_blank" rel="noopener noreferrer"><img src={f.url} alt={alt} className="w-full max-w-xs aspect-video object-contain rounded-lg border border-line bg-white" /></a>;
}

const Text = ({ children }: { children: React.ReactNode }) => <div className="whitespace-pre-wrap text-gray-800">{children}</div>;
const Empty = () => <span className="text-gray-400">—</span>;
const Pair = ({ label, value }: { label: React.ReactNode; value: unknown }) => (
  <div className="grid sm:grid-cols-[10rem_1fr] gap-x-3 gap-y-0.5 py-1.5 border-t border-gray-100 first:border-t-0">
    <div className="text-xs font-semibold text-gray-500 pt-0.5">{label}</div>
    {has(value) ? <Text>{str(value)}</Text> : <Empty />}
  </div>
);
const LinkOut = ({ href, label }: { href: unknown; label: string }) => has(href)
  ? <a href={str(href)} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 text-brand font-semibold break-all"><ExternalLink className="w-4 h-4 flex-shrink-0" />{label}</a>
  : <p className="text-sm text-gray-400">Nog geen link geplakt.</p>;

export function Answer({ wv, data, files, words }: { wv: string; data: Data; files: Map<string, AnswerFile>; words: string[] }) {
  const d = data || {};
  switch (wv) {
    case 'A':
      return isFile(d.file) ? <Media v={d.file} files={files} alt="Opname" /> : <Empty />;
    case 'B': {
      const marks = (d.marks || {}) as Record<string, string>;
      const by = (c: string) => [...new Set(Object.entries(marks).filter(([, v]) => v === c).sort((a, b) => +a[0] - +b[0]).map(([i]) => words[+i]).filter(Boolean))];
      return <div className="space-y-1">{([['blue', 'Begrijp ik niet', 'bg-blue-500'], ['green', 'Kan ik niet goed lezen', 'bg-green-500'], ['red', 'Kan ik niet spellen', 'bg-red-500']] as const).map(([c, l, dot]) => (
        <div key={c} className="flex gap-2 items-start"><span className={`mt-1.5 w-2.5 h-2.5 rounded-full flex-shrink-0 ${dot}`} /><span className="text-xs font-semibold text-gray-500 w-40 flex-shrink-0 pt-0.5">{l}</span><span>{by(c).join(', ') || <Empty />}</span></div>
      ))}</div>;
    }
    case 'C': {
      const check = (d.check || {}) as Record<string, boolean>;
      return <div className="space-y-2"><LinkOut href={d.link} label="Schermopname openen" />
        <p className="text-xs text-gray-500">Afgevinkt: {C_STEPS.filter(([k]) => check[k]).map(([, t]) => t).join(' · ') || 'niets'}</p></div>;
    }
    case 'D': {
      const items = (d.items || {}) as Record<string, Data>;
      const list = Object.entries(items).filter(([, it]) => has(it.def) || isFile(it.img) || isFile(it.sketch) || (typeof it.img === 'string' && it.img.startsWith('http')));
      if (!list.length) return <Empty />;
      return <div className="space-y-3">{list.map(([w, it]) => (
        <div key={w} className="grid sm:grid-cols-[10rem_1fr] gap-3 border-t border-gray-100 pt-2 first:border-t-0 first:pt-0">
          <div className="font-bold">{w}</div>
          <div className="space-y-2">{has(it.def) ? <Text>{str(it.def)}</Text> : <Empty />}
            <div className="flex flex-wrap gap-2">
              {typeof it.img === 'string' && it.img.startsWith('http') ? <img src={it.img} alt={`Foto van ${w}`} className="w-full max-w-xs aspect-video object-contain rounded-lg border border-line" /> : <Media v={it.img} files={files} alt={`Foto van ${w}`} />}
              <Media v={it.sketch} files={files} alt={`Schets van ${w}`} />
            </div></div>
        </div>))}</div>;
    }
    case 'E': {
      const res = Object.values((d.res || {}) as Record<string, string>);
      return <p>{res.filter(r => r === 'ok').length} zinnen in één keer juist, {res.filter(r => r !== 'ok').length} zinnen opnieuw geprobeerd.</p>;
    }
    case 'F': case 'N': {
      const pic = wv === 'F' ? 'f' : 'd', cap = wv === 'F' ? 'c' : 'k';
      const idx = slots(d, [pic, cap]).filter(i => isFile(d[pic + i]) || has(d[cap + i]));
      return <div className="space-y-3">
        {idx.length ? <div className="grid grid-cols-2 md:grid-cols-4 gap-3">{idx.map(i => (
          <div key={i} className="space-y-1"><div className="text-xs font-semibold text-gray-500">{wv === 'F' ? 'Vak' : 'Moment'} {i + 1}</div><Media v={d[pic + i]} files={files} alt={`Tekening ${i + 1}`} />{has(d[cap + i]) && <Text>{str(d[cap + i])}</Text>}</div>
        ))}</div> : wv === 'F' && !isFile(d.photo) ? <Empty /> : null}
        {wv === 'F' && isFile(d.photo) && <div><div className="text-xs font-semibold text-gray-500">Foto van tekening op papier</div><Media v={d.photo} files={files} alt="Foto van tekening" /></div>}
        {wv === 'N' && <LinkOut href={d.link} label="Schermopname openen" />}
      </div>;
    }
    case 'G': {
      const idx = slots(d, ['img', 'a', 'b']).filter(i => isFile(d['img' + i]) || has(d['a' + i]) || has(d['b' + i]));
      if (!idx.length) return <Empty />;
      return <div className="grid sm:grid-cols-2 gap-3">{idx.map(i => (
        <div key={i} className="space-y-1"><div className="text-xs font-semibold text-gray-500">Screenshot {i + 1}</div><Media v={d['img' + i]} files={files} alt={`Screenshot ${i + 1}`} />
          <Pair label="Wat zie je?" value={d['a' + i]} /><Pair label="Wat leer je hier?" value={d['b' + i]} /></div>))}</div>;
    }
    case 'H': {
      const idx = slots(d, ['q', 'a']).filter(i => has(d['q' + i]) || has(d['a' + i]));
      return <div>
        <p className="text-sm text-gray-500 mb-1">Interviewer: <b className="text-gray-800">{str(d.wie1) || '—'}</b> · Geïnterviewde: <b className="text-gray-800">{str(d.wie2) || '—'}</b></p>
        {idx.length ? idx.map(i => <div key={i} className="py-1.5 border-t border-gray-100"><div className="font-semibold">Vraag {i + 1}: {str(d['q' + i]) || '—'}</div><Text>{str(d['a' + i]) || '—'}</Text></div>) : <Empty />}
      </div>;
    }
    case 'I': {
      const tags = (d.tags || {}) as Record<string, string>;
      const kinds = [...new Set(Object.values(tags))];
      if (!kinds.length) return <Empty />;
      return <div>{kinds.map(k => {
        const ws = Object.entries(tags).filter(([, v]) => v === k).sort((a, b) => +a[0] - +b[0]).map(([i]) => words[+i]).filter(Boolean);
        return <Pair key={k} label={`${WOORDSOORTEN[k] || k} (${ws.length})`} value={ws.join(', ')} />;
      })}</div>;
    }
    case 'J':
      return <div>{VRAAGWOORDEN.map(q => <Pair key={q} label={q} value={d[q]} />)}</div>;
    case 'K':
      return has(d.text) ? <Text>{str(d.text)}</Text> : <Empty />;
    case 'L': {
      const tries = (Array.isArray(d.tries) ? d.tries : []) as { sec: number; err: number }[];
      if (!tries.length) return <Empty />;
      return <table className="text-sm tabular-nums"><thead><tr className="text-xs text-gray-500 text-left"><th className="pr-4">Poging</th><th className="pr-4">Tijd</th><th className="pr-4">Woorden/min</th><th>Fouten</th></tr></thead>
        <tbody>{tries.map((t, i) => <tr key={i}><td className="pr-4">{i + 1}</td><td className="pr-4">{t.sec.toFixed(1)} s</td><td className="pr-4 font-bold">{words.length ? Math.round(words.length * 60 / t.sec) : '—'}</td><td>{t.err}</td></tr>)}</tbody></table>;
    }
    case 'M': {
      const idx = slots(d, ['arg', 'bew'], 1).filter(i => has(d['arg' + i]) || has(d['bew' + i]));
      return <div>
        <p className="mb-1">Standpunt: <b>{d.kant === 'ja' ? 'akkoord' : d.kant === 'nee' ? 'niet akkoord' : '—'}</b></p>
        {idx.map(i => <div key={i} className="py-1.5 border-t border-gray-100"><Pair label={`Argument ${i}`} value={d['arg' + i]} /><Pair label="Bewijs" value={d['bew' + i]} /></div>)}
        <Pair label="Wat zegt de andere kant?" value={d.tegen} /><Pair label="Mijn antwoord daarop" value={d.weerleg} />
      </div>;
    }
    default:
      return <pre className="text-xs whitespace-pre-wrap">{JSON.stringify(d, null, 2)}</pre>;
  }
}
