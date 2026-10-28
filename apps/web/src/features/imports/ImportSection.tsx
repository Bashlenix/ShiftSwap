import {
  MEMBER_CSV_COLUMNS,
  SHIFT_CSV_COLUMNS,
  type ImportCounts,
  type ImportResultDto,
  type ImportRowError,
  type ImportWarning,
} from '@shiftswap/shared';
import { useRef, useState, type ChangeEvent } from 'react';
import { Button } from '../../components/ui/button';
import { Label } from '../../components/ui/label';
import { Table, TableCaption, TD, TH, THead, TR } from '../../components/ui/table';
import { ApiError, apiSendText } from '../../lib/api';
import { errorMessage } from '../../lib/error-messages';
import { controlClass } from '../../components/ui/control';
import { cn } from '../../lib/utils';
import { orgApi, useOrg } from '../org/useOrg';
import { importMessage, warningMessage } from './import-messages';
import { templateHref } from './templates';

type Entity = 'members' | 'shifts';

const COPY = {
  members: {
    title: 'Import members',
    template: 'Download member template',
    filename: 'member-template.csv',
    columns: MEMBER_CSV_COLUMNS,
  },
  shifts: {
    title: 'Import shifts',
    template: 'Download shift template',
    filename: 'shift-template.csv',
    columns: SHIFT_CSV_COLUMNS,
  },
} as const;

const linkClass =
  'inline-flex min-h-11 items-center text-sm font-medium text-brand-strong underline underline-offset-4';

type Outcome =
  | { kind: 'checked'; text: string; counts: ImportCounts; clean: boolean }
  | { kind: 'imported'; counts: ImportCounts }
  | { kind: 'failed' };

function readText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });
}

function rowsOf(err: unknown): ImportRowError[] | null {
  if (!(err instanceof ApiError) || err.code !== 'IMPORT_INVALID') return null;
  const rows = err.details?.rows;
  return Array.isArray(rows) && rows.length > 0 ? (rows as ImportRowError[]) : null;
}

export function ImportSection({ entity }: { entity: Entity }) {
  const org = useOrg();
  const copy = COPY[entity];
  const headingId = `import-${entity}`;

  // The exact text read from the chosen file; check and import both send this string.
  const [text, setText] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [errors, setErrors] = useState<ImportRowError[]>([]);
  const [warnings, setWarnings] = useState<ImportWarning[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [applying, setApplying] = useState(false);
  const inFlight = useRef(false);
  // Bumped on every new file so an answer for the previous file is dropped.
  const generation = useRef(0);

  const reset = () => {
    setOutcome(null);
    setErrors([]);
    setWarnings([]);
    setFailure(null);
  };

  const onFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    const mine = ++generation.current;
    reset();
    setText(null);
    if (!file) return;
    try {
      const read = await readText(file);
      if (generation.current === mine) setText(read);
    } catch {
      if (generation.current === mine) setFailure('Could not read this file. Please try again.');
    }
  };

  async function run(dryRun: boolean) {
    if (text === null || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setApplying(!dryRun);
    const mine = generation.current;
    const sent = text;
    try {
      const result = await apiSendText<ImportResultDto>(
        'POST',
        orgApi(org, `/imports/${entity}?dryRun=${dryRun}`),
        sent,
      );
      if (generation.current !== mine) return;
      setFailure(null);
      setErrors(result.errors);
      setWarnings(result.warnings);
      setOutcome(
        dryRun
          ? {
              kind: 'checked',
              text: sent,
              counts: result.counts,
              clean: result.errors.length === 0,
            }
          : { kind: 'imported', counts: result.counts },
      );
    } catch (err) {
      if (generation.current !== mine) return;
      const rows = rowsOf(err);
      if (rows) {
        setOutcome({ kind: 'failed' });
        setWarnings([]);
        setErrors(rows);
        setFailure(null);
      } else if (dryRun) {
        setOutcome({ kind: 'failed' });
        setWarnings([]);
        setErrors([]);
        setFailure(errorMessage(err));
      } else {
        // A 429 or network error on apply says nothing about the file: keep the clean check.
        setFailure(errorMessage(err));
      }
    } finally {
      inFlight.current = false;
      setBusy(false);
      setApplying(false);
    }
  }

  const canImport = !busy && outcome?.kind === 'checked' && outcome.clean && outcome.text === text;
  const counts =
    outcome?.kind === 'checked' || outcome?.kind === 'imported' ? outcome.counts : null;

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <h2 id={headingId} className="text-lg font-semibold text-slate-900">
        {copy.title}
      </h2>
      <div className="flex max-w-md flex-col gap-2">
        <Label htmlFor={`${headingId}-file`}>CSV file</Label>
        <input
          id={`${headingId}-file`}
          type="file"
          accept=".csv,text/csv"
          disabled={applying}
          onChange={(e) => void onFile(e)}
          className={cn(controlClass, 'h-auto py-2')}
        />
        <a href={templateHref(copy.columns)} download={copy.filename} className={linkClass}>
          {copy.template}
        </a>
      </div>
      <div className="flex flex-wrap gap-3">
        <Button
          type="button"
          variant="outline"
          disabled={text === null || busy}
          onClick={() => void run(true)}
        >
          Check file
        </Button>
        <Button type="button" disabled={!canImport} onClick={() => void run(false)}>
          Import
        </Button>
      </div>
      <div role="status" className="text-sm text-slate-900">
        {outcome?.kind === 'checked' &&
          `${counts!.create} to create · ${counts!.update} to update · ${counts!.unchanged} unchanged`}
        {outcome?.kind === 'imported' &&
          `Imported: ${counts!.create} created, ${counts!.update} updated.`}
      </div>
      <div aria-live="polite" className="flex flex-col gap-4">
        {failure && <p className="text-sm font-medium text-danger">{failure}</p>}
        {errors.length > 0 && (
          <Table>
            <TableCaption>Problems in this file</TableCaption>
            <THead>
              <TR>
                <TH>Line</TH>
                <TH>Column</TH>
                <TH>Problem</TH>
              </TR>
            </THead>
            <tbody>
              {errors.map((e, i) => (
                <TR key={i}>
                  <TD>{e.row > 0 ? e.row : 'Whole file'}</TD>
                  <TD>{e.column ?? '—'}</TD>
                  <TD>{importMessage(e)}</TD>
                </TR>
              ))}
            </tbody>
          </Table>
        )}
        {warnings.length > 0 && (
          <div>
            <h3 id={`${headingId}-warnings`} className="text-sm font-semibold text-slate-900">
              Check these rows
            </h3>
            <ul aria-labelledby={`${headingId}-warnings`} className="mt-1 list-disc pl-5 text-sm">
              {warnings.map((w, i) => (
                <li key={i}>
                  Line {w.row}: {warningMessage(w)}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
