import React, { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { Button } from '../ui/Button';
import { QRCardGenerator } from '../webwijzer/QRCardGenerator';
import { hasPreLeakCard, type CredentialStudent } from '../../lib/studentCredentials';
import { AlertTriangle, Copy, CreditCard, Key, Printer, RefreshCw, X } from 'lucide-react';

/**
 * Bulk "pincodes" and "nieuwe kaarten" for a class, a group or a whole school.
 *
 * PINs are stored hashed (set_student_pin / rotate_student_credentials); a new
 * PIN is visible exactly once, in the PIN-overzicht this component shows right
 * after the change. Both RPCs are SECURITY INVOKER, so coach RLS decides which
 * children may be touched. Renewal is always opt-in: nothing here runs unless a
 * coach selects children and confirms.
 */


// rotate_student_credentials hashes ~18 ms per new PIN; the authenticated role
// has an 8 s statement timeout, so rotate in chunks.
const ROTATE_CHUNK = 40;
// set_student_pin is one call per child; a few in parallel keeps a whole school fast enough.
const PIN_CONCURRENCY = 6;

type PinAction = 'random' | 'same' | 'remove';
type PinMode = 'keep' | 'renew' | 'all' | 'remove';

interface ResultRow {
  id: string;
  name: string;
  code?: string | null;
  newPin: string | null;
  hasPin: boolean;
}

interface BulkResult {
  kind: 'pin' | 'rotate';
  title: string;
  rows: ResultRow[];
  failed: { name: string; error: string }[];
  /** Same PIN for everyone: shown once at the top instead of on every line. */
  samePin?: string;
}

const fullName = (s: { first_name: string; last_name: string }) => `${s.first_name} ${s.last_name}`.trim();

const sortByName = <T extends { name: string }>(rows: T[]) =>
  [...rows].sort((a, b) => a.name.localeCompare(b.name, 'nl'));

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const errorText = (e: unknown) =>
  (e && typeof e === 'object' && 'message' in e ? String((e as { message: unknown }).message) : String(e)) || 'onbekende fout';

async function runPool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>, onProgress: () => void) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++];
      await fn(item);
      onProgress();
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

interface StudentCredentialsBulkProps {
  schoolId: string;
  schoolName?: string;
  /** e.g. "klas 3A" or the school name; printed on the PIN-overzicht. */
  contextLabel: string;
  /** The selected children (only these are ever changed). */
  selected: CredentialStudent[];
  onSelectAll: () => void;
  onClearSelection: () => void;
  onClose: () => void;
  /** Called after a change, so the parent can reload has_pin / credentials_rotated_at. */
  onChanged: () => void;
  selectAllLabel?: string;
}

/** Sticky action bar shown while a coach is selecting children. */
export function StudentCredentialsBulk({
  schoolId,
  schoolName,
  contextLabel,
  selected,
  onSelectAll,
  onClearSelection,
  onClose,
  onChanged,
  selectAllLabel = 'Alles selecteren',
}: StudentCredentialsBulkProps) {
  const [dialog, setDialog] = useState<'pin' | 'rotate' | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<BulkResult | null>(null);
  const [cardIds, setCardIds] = useState<string[] | null>(null);
  const [resolvedSchoolName, setResolvedSchoolName] = useState(schoolName ?? '');

  useEffect(() => {
    if (schoolName) { setResolvedSchoolName(schoolName); return; }
    supabase.from('schools').select('name').eq('id', schoolId).maybeSingle()
      .then(({ data }) => setResolvedSchoolName(data?.name ?? ''));
  }, [schoolId, schoolName]);

  const withPin = selected.filter(s => s.has_pin).length;
  const busy = progress !== null;

  const runPinAction = async (action: PinAction, samePin: string) => {
    const targets = action === 'remove' ? selected.filter(s => s.has_pin) : selected;
    const rows: ResultRow[] = [];
    const failed: BulkResult['failed'] = [];
    let done = 0;
    setProgress({ done: 0, total: targets.length });
    const pinArg = action === 'random' ? 'random' : action === 'same' ? samePin : null;
    await runPool(targets, PIN_CONCURRENCY, async (s) => {
      try {
        const { data, error } = await supabase.rpc('set_student_pin', { p_student_id: s.id, p_pin: pinArg });
        if (error) throw error;
        const row = Array.isArray(data) ? data[0] : data;
        rows.push({
          id: s.id,
          name: fullName(s),
          newPin: action === 'random' ? row?.new_pin ?? null : action === 'same' ? samePin : null,
          hasPin: !!row?.has_pin,
        });
      } catch (e) {
        failed.push({ name: fullName(s), error: errorText(e) });
      }
    }, () => setProgress({ done: ++done, total: targets.length }));
    setProgress(null);
    setDialog(null);
    setResult({
      kind: 'pin',
      title: action === 'remove' ? 'Pincodes verwijderd' : 'Nieuwe pincodes',
      rows: sortByName(rows),
      failed,
      samePin: action === 'same' ? samePin : undefined,
    });
    onChanged();
  };

  const runRotate = async (mode: PinMode) => {
    const ids = selected.map(s => s.id);
    const names = new Map(selected.map(s => [s.id, fullName(s)]));
    const rows: ResultRow[] = [];
    const failed: BulkResult['failed'] = [];
    setProgress({ done: 0, total: ids.length });
    for (let i = 0; i < ids.length; i += ROTATE_CHUNK) {
      const chunk = ids.slice(i, i + ROTATE_CHUNK);
      try {
        const { data, error } = await supabase.rpc('rotate_student_credentials', {
          p_student_ids: chunk,
          p_pin_mode: mode,
        });
        if (error) throw error;
        const returned = (data ?? []) as Array<{
          id: string; first_name: string; last_name: string; student_code: string;
          access_hash: string; has_pin: boolean; new_pin: string | null;
        }>;
        const seen = new Set<string>();
        for (const r of returned) {
          seen.add(r.id);
          rows.push({ id: r.id, name: fullName(r), code: r.student_code, newPin: r.new_pin, hasPin: r.has_pin });
        }
        for (const id of chunk) {
          if (!seen.has(id)) failed.push({ name: names.get(id) ?? id, error: 'geen toegang of niet meer actief' });
        }
      } catch (e) {
        // This chunk rolled back as a whole: those children keep their old card.
        for (const id of chunk) failed.push({ name: names.get(id) ?? id, error: errorText(e) });
      }
      setProgress({ done: Math.min(i + ROTATE_CHUNK, ids.length), total: ids.length });
    }
    setProgress(null);
    setDialog(null);
    setResult({ kind: 'rotate', title: 'Nieuwe kaarten', rows: sortByName(rows), failed });
    onChanged();
  };

  return (
    <>
      <div className="sticky bottom-4 z-30 mt-4">
        <div className="bg-white border border-gray-200 shadow-lg rounded-2xl px-4 py-3 flex flex-wrap items-center gap-3">
          <span className="text-sm font-semibold text-gray-900">
            {selected.length} {selected.length === 1 ? 'kind' : 'kinderen'} geselecteerd
          </span>
          <button onClick={onSelectAll} className="text-sm text-blue-600 hover:underline">{selectAllLabel}</button>
          {selected.length > 0 && (
            <button onClick={onClearSelection} className="text-sm text-gray-500 hover:underline">Niets selecteren</button>
          )}
          <div className="flex-1" />
          <Button variant="secondary" size="sm" disabled={selected.length === 0 || busy} onClick={() => setDialog('pin')}>
            <Key className="w-4 h-4 mr-2" />
            Pincodes…
          </Button>
          <Button variant="secondary" size="sm" disabled={selected.length === 0 || busy} onClick={() => setDialog('rotate')}>
            <RefreshCw className="w-4 h-4 mr-2" />
            Nieuwe kaarten…
          </Button>
          <button onClick={onClose} className="p-1.5 text-gray-400 hover:text-gray-700 hover:bg-gray-100 rounded-lg" title="Selecteren stoppen">
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {dialog === 'pin' && (
        <PinDialog
          count={selected.length}
          withPin={withPin}
          progress={progress}
          onCancel={() => !busy && setDialog(null)}
          onConfirm={runPinAction}
        />
      )}
      {dialog === 'rotate' && (
        <RotateDialog
          count={selected.length}
          withPin={withPin}
          progress={progress}
          onCancel={() => !busy && setDialog(null)}
          onConfirm={runRotate}
        />
      )}
      {result && !cardIds && (
        <ResultSheet
          result={result}
          contextLabel={contextLabel}
          schoolName={resolvedSchoolName}
          onPrintCards={result.kind === 'rotate' && result.rows.length > 0 ? () => setCardIds(result.rows.map(r => r.id)) : undefined}
          onClose={() => { setResult(null); onClearSelection(); }}
        />
      )}
      {cardIds && (
        <QRCardGenerator
          focusSchool={{ id: schoolId, name: resolvedSchoolName }}
          onlyStudentIds={cardIds}
          onClose={() => setCardIds(null)}
        />
      )}
    </>
  );
}

function Modal({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={onClose}>
      <div
        className="bg-white rounded-xl shadow-sm border border-gray-200 p-6 max-w-lg w-full max-h-[90vh] overflow-y-auto"
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}

function ProgressLine({ progress }: { progress: { done: number; total: number } | null }) {
  if (!progress) return null;
  return (
    <p className="text-sm text-gray-600 mt-3">
      Bezig… {progress.done} / {progress.total}
    </p>
  );
}

function PinDialog({ count, withPin, progress, onCancel, onConfirm }: {
  count: number;
  withPin: number;
  progress: { done: number; total: number } | null;
  onCancel: () => void;
  onConfirm: (action: PinAction, samePin: string) => void;
}) {
  const [action, setAction] = useState<PinAction>('random');
  const [samePin, setSamePin] = useState('');
  const busy = progress !== null;
  const valid = action !== 'same' || /^[0-9]{4}$/.test(samePin);
  const affected = action === 'remove' ? withPin : count;

  const option = (value: PinAction, label: string, hint: string) => (
    <label className={`flex items-start gap-3 p-3 rounded-lg border cursor-pointer ${action === value ? 'border-blue-500 bg-blue-50' : 'border-gray-200'}`}>
      <input type="radio" name="pin-action" checked={action === value} onChange={() => setAction(value)} className="mt-1" disabled={busy} />
      <span>
        <span className="font-medium text-gray-900">{label}</span>
        <span className="block text-sm text-gray-500">{hint}</span>
      </span>
    </label>
  );

  return (
    <Modal onClose={onCancel}>
      <h3 className="text-lg font-semibold text-gray-900 mb-1">Pincodes voor {count} {count === 1 ? 'kind' : 'kinderen'}</h3>
      <p className="text-sm text-gray-600 mb-4">
        {withPin} van hen {withPin === 1 ? 'heeft' : 'hebben'} nu een pincode. De QR-kaart en de code blijven gewoon werken.
      </p>
      <div className="space-y-2">
        {option('random', 'Nieuwe willekeurige pincode voor elk kind', 'Elk kind krijgt een eigen pincode van 4 cijfers.')}
        {option('same', 'Zelfde pincode voor iedereen…', 'Handig voor jonge kinderen. Iedereen in de selectie krijgt dezelfde 4 cijfers.')}
        {action === 'same' && (
          <input
            type="text"
            inputMode="numeric"
            autoFocus
            maxLength={4}
            value={samePin}
            onChange={(e) => setSamePin(e.target.value.replace(/\D/g, '').slice(0, 4))}
            placeholder="4 cijfers"
            className="ml-8 w-32 px-3 py-2 border border-gray-300 rounded-lg font-mono text-lg tracking-widest"
            disabled={busy}
          />
        )}
        {option('remove', 'Pincode verwijderen', 'Inloggen met de code of QR-kaart alleen volstaat dan.')}
      </div>
      <p className="text-sm text-gray-600 mt-4">
        {action === 'remove'
          ? `${withPin} ${withPin === 1 ? 'pincode wordt' : 'pincodes worden'} verwijderd.`
          : `Pincodes worden versleuteld bewaard: je ziet de nieuwe pincodes één keer, daarna kun je ze afdrukken of kopiëren. Bestaande pincodes (${withPin}) worden vervangen.`}
      </p>
      <ProgressLine progress={progress} />
      <div className="flex justify-end gap-3 mt-5">
        <Button variant="secondary" onClick={onCancel} disabled={busy}>Annuleren</Button>
        <Button
          variant={action === 'remove' ? 'danger' : 'primary'}
          disabled={!valid || affected === 0}
          loading={busy}
          onClick={() => onConfirm(action, samePin)}
        >
          {action === 'remove' ? 'Verwijderen' : 'Pincodes maken'}
        </Button>
      </div>
    </Modal>
  );
}

function RotateDialog({ count, withPin, progress, onCancel, onConfirm }: {
  count: number;
  withPin: number;
  progress: { done: number; total: number } | null;
  onCancel: () => void;
  onConfirm: (mode: PinMode) => void;
}) {
  const [mode, setMode] = useState<PinMode>(withPin > 0 ? 'renew' : 'keep');
  const [understood, setUnderstood] = useState(false);
  const busy = progress !== null;

  const option = (value: PinMode, label: string, hint?: string) => (
    <label className={`flex items-start gap-3 p-2.5 rounded-lg border cursor-pointer ${mode === value ? 'border-blue-500 bg-blue-50' : 'border-gray-200'}`}>
      <input type="radio" name="pin-mode" checked={mode === value} onChange={() => setMode(value)} className="mt-1" disabled={busy} />
      <span>
        <span className="font-medium text-gray-900">{label}</span>
        {hint && <span className="block text-sm text-gray-500">{hint}</span>}
      </span>
    </label>
  );

  return (
    <Modal onClose={onCancel}>
      <h3 className="text-lg font-semibold text-gray-900 mb-3">Nieuwe kaarten voor {count} {count === 1 ? 'kind' : 'kinderen'}</h3>
      <div className="flex gap-3 p-3 bg-amber-50 border border-amber-200 rounded-lg text-sm text-amber-900 mb-4">
        <AlertTriangle className="w-5 h-5 flex-shrink-0 text-amber-600" />
        <p>
          De oude QR-kaarten en codes werken meteen niet meer. Ook op tablets waar deze kinderen onthouden waren,
          moeten ze opnieuw inloggen.
        </p>
      </div>
      <p className="text-sm font-medium text-gray-700 mb-2">Pincode ({withPin} van de {count} {withPin === 1 ? 'heeft' : 'hebben'} er nu een)</p>
      <div className="space-y-2">
        {option('keep', 'Pincode behouden')}
        {option('renew', 'Nieuwe pincode voor wie er een heeft', withPin > 0 ? 'Aanbevolen: de oude pincodes waren tot 30 november niet goed afgeschermd.' : undefined)}
        {option('all', 'Iedereen een (nieuwe) pincode')}
        {option('remove', 'Geen pincode', 'Bestaande pincodes worden verwijderd.')}
      </div>
      <p className="text-sm text-gray-600 mt-3">
        Nieuwe pincodes zie je één keer, op een apart PIN-overzicht voor jezelf. Ze komen nooit op de kaart van het kind.
      </p>
      <label className="flex items-start gap-2 mt-4 text-sm text-gray-800 cursor-pointer">
        <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} className="mt-0.5" disabled={busy} />
        Ik begrijp dat de oude kaarten van deze {count} {count === 1 ? 'kind' : 'kinderen'} meteen ongeldig worden en dat ik nieuwe kaarten moet afdrukken.
      </label>
      <ProgressLine progress={progress} />
      <div className="flex justify-end gap-3 mt-5">
        <Button variant="secondary" onClick={onCancel} disabled={busy}>Annuleren</Button>
        <Button variant="danger" disabled={!understood} loading={busy} onClick={() => onConfirm(mode)}>
          <RefreshCw className="w-4 h-4 mr-2" />
          Nieuwe kaarten maken
        </Button>
      </div>
    </Modal>
  );
}

function ResultSheet({ result, contextLabel, schoolName, onPrintCards, onClose }: {
  result: BulkResult;
  contextLabel: string;
  schoolName: string;
  onPrintCards?: () => void;
  onClose: () => void;
}) {
  const pinRows = result.rows.filter(r => r.newPin);
  const hasPins = pinRows.length > 0;
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const today = new Date().toLocaleDateString('nl-BE');

  const sheetRows = result.kind === 'rotate' ? result.rows : pinRows;

  // Prints through a hidden iframe: no pop-up window that a school browser could block.
  const printOverview = () => {
    const showCode = result.kind === 'rotate';
    const body = sheetRows.map(r => `<tr><td>${escapeHtml(r.name)}</td>${showCode ? `<td class="mono">${escapeHtml(r.code ?? '')}</td>` : ''}<td class="mono">${escapeHtml(r.newPin ?? (r.hasPin ? '(ongewijzigd)' : '—'))}</td></tr>`).join('');
    const html = `<!doctype html><html lang="nl"><head><meta charset="utf-8"><title>PIN-overzicht</title>
<style>
  body{font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;margin:24px;color:#111}
  h1{font-size:20px;margin:0 0 4px} .warn{background:#fef3c7;border:1px solid #f59e0b;padding:8px 12px;border-radius:6px;font-weight:600;margin:12px 0}
  .meta{color:#555;font-size:13px} table{border-collapse:collapse;width:100%;margin-top:12px;font-size:14px}
  th,td{border:1px solid #ccc;padding:6px 10px;text-align:left} th{background:#f3f4f6} .mono{font-family:Menlo,Consolas,monospace;font-size:15px;letter-spacing:1px}
  @media print{body{margin:10mm}}
</style></head><body>
<h1>PIN-overzicht</h1>
<div class="warn">Niet aan de leerling geven. Bewaar dit blad bij de leerkracht.</div>
<div class="meta">${escapeHtml(schoolName)}${contextLabel && contextLabel !== schoolName ? ' · ' + escapeHtml(contextLabel) : ''} · ${escapeHtml(today)}</div>
${result.samePin ? `<p><strong>Pincode voor iedereen hieronder: <span class="mono">${escapeHtml(result.samePin)}</span></strong></p>` : ''}
<table><thead><tr><th>Leerling</th>${showCode ? '<th>Nieuwe code</th>' : ''}<th>Pincode</th></tr></thead><tbody>${body}</tbody></table>
<p class="meta">Pincodes worden versleuteld bewaard en zijn later niet meer op te vragen. Vergeten? Maak een nieuwe pincode.</p>
</body></html>`;
    const iframe = document.createElement('iframe');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
    document.body.appendChild(iframe);
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    if (!doc || !win) { iframe.remove(); alert('Afdrukken lukte niet. Gebruik Kopiëren.'); return; }
    doc.open();
    doc.write(html);
    doc.close();
    // The PINs must not linger in the page: drop the iframe once printing is done.
    win.addEventListener('afterprint', () => setTimeout(() => iframe.remove(), 0));
    setTimeout(() => iframe.remove(), 5 * 60 * 1000);
    setTimeout(() => { win.focus(); win.print(); }, 200);
    setSaved(true);
  };

  const copyOverview = async () => {
    const showCode = result.kind === 'rotate';
    const lines = [
      'PIN-overzicht (niet aan de leerling geven)',
      `${schoolName}${contextLabel && contextLabel !== schoolName ? ' · ' + contextLabel : ''} · ${today}`,
      '',
      ['Leerling', ...(showCode ? ['Code'] : []), 'Pincode'].join('\t'),
      ...sheetRows.map(r => [r.name, ...(showCode ? [r.code ?? ''] : []), r.newPin ?? (r.hasPin ? '(ongewijzigd)' : '-')].join('\t')),
    ];
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopied(true);
      setSaved(true);
    } catch {
      alert('Kopiëren lukte niet. Gebruik Afdrukken.');
    }
  };

  const close = () => {
    if (hasPins && !saved && !confirm('De nieuwe pincodes zijn hierna niet meer zichtbaar. Toch sluiten zonder af te drukken of te kopiëren?')) return;
    onClose();
  };

  return (
    <Modal onClose={close}>
      <div className="flex items-start justify-between mb-2">
        <h3 className="text-lg font-semibold text-gray-900">{result.title}</h3>
        <button onClick={close} className="p-1 text-gray-400 hover:text-gray-700"><X className="w-5 h-5" /></button>
      </div>
      <p className="text-sm text-gray-700 mb-3">
        {result.kind === 'rotate'
          ? `${result.rows.length} ${result.rows.length === 1 ? 'kind heeft' : 'kinderen hebben'} een nieuwe code en QR-kaart.`
          : result.samePin
            ? `${pinRows.length} ${pinRows.length === 1 ? 'kind heeft' : 'kinderen hebben'} nu pincode ${result.samePin}.`
            : `${result.rows.length} ${result.rows.length === 1 ? 'kind' : 'kinderen'} aangepast.`}
      </p>

      {hasPins && (
        <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-sm text-amber-900 mb-3">
          <strong>PIN-overzicht, niet aan de leerling geven.</strong> Je ziet deze pincodes alleen nu: druk ze af of kopieer ze.
        </div>
      )}

      {sheetRows.length > 0 && (
        <div className="max-h-72 overflow-y-auto border border-gray-200 rounded-lg mb-3">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 sticky top-0">
              <tr>
                <th className="text-left px-3 py-2 font-medium text-gray-600">Leerling</th>
                {result.kind === 'rotate' && <th className="text-left px-3 py-2 font-medium text-gray-600">Code</th>}
                <th className="text-left px-3 py-2 font-medium text-gray-600">Pincode</th>
              </tr>
            </thead>
            <tbody>
              {sheetRows.map(r => (
                <tr key={r.id} className="border-t border-gray-100">
                  <td className="px-3 py-1.5">{r.name}</td>
                  {result.kind === 'rotate' && <td className="px-3 py-1.5 font-mono">{r.code}</td>}
                  <td className="px-3 py-1.5 font-mono font-semibold text-green-700">
                    {r.newPin ?? <span className="font-sans font-normal text-gray-400">{r.hasPin ? 'ongewijzigd' : 'geen'}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {result.failed.length > 0 && (
        <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-800 mb-3">
          <strong>Niet gelukt voor {result.failed.length}:</strong>{' '}
          {result.failed.slice(0, 8).map(f => `${f.name} (${f.error})`).join(', ')}
          {result.failed.length > 8 ? '…' : ''}
          {result.kind === 'rotate' && <span className="block mt-1">Hun oude kaart werkt nog.</span>}
        </div>
      )}

      <div className="flex flex-wrap justify-end gap-2 mt-4">
        {sheetRows.length > 0 && (
          <>
            <Button variant="secondary" size="sm" onClick={copyOverview}>
              <Copy className="w-4 h-4 mr-2" />
              {copied ? 'Gekopieerd' : 'Kopiëren'}
            </Button>
            <Button variant="secondary" size="sm" onClick={printOverview}>
              <Printer className="w-4 h-4 mr-2" />
              PIN-overzicht afdrukken
            </Button>
          </>
        )}
        {onPrintCards && (
          <Button size="sm" onClick={onPrintCards} title="Na de kaarten kom je terug op dit overzicht">
            <CreditCard className="w-4 h-4 mr-2" />
            Kaarten afdrukken
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={close}>Sluiten</Button>
      </div>
    </Modal>
  );
}

/** Informative banner: children whose card dates from before 30 November. Old cards keep working. */
export function PreLeakCardsBanner({ students, onSelect }: {
  students: CredentialStudent[];
  onSelect?: (ids: string[]) => void;
}) {
  const old = students.filter(hasPreLeakCard);
  if (old.length === 0) return null;
  return (
    <div className="flex flex-wrap items-start gap-3 p-3 mb-4 bg-amber-50 border border-amber-200 rounded-lg text-sm text-amber-900">
      <CreditCard className="w-5 h-5 flex-shrink-0 text-amber-600 mt-0.5" />
      <p className="flex-1 min-w-[16rem]">
        <strong>{old.length === students.length ? `Alle ${old.length}` : old.length} {old.length === 1 ? 'kind heeft' : 'kinderen hebben'} een kaart van vóór 30 november.</strong>{' '}
        Die kaarten werken nog, maar hun codes waren tot 30 november leesbaar voor buitenstaanders.
        Druk nieuwe kaarten af wanneer het jullie past.
      </p>
      {onSelect && (
        <button
          onClick={() => onSelect(old.map(s => s.id))}
          className="text-sm font-medium text-amber-800 underline hover:text-amber-950"
        >
          Deze kinderen selecteren
        </button>
      )}
    </div>
  );
}
