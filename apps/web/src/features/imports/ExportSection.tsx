import { useRef, useState } from 'react';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { apiFetchBlob } from '../../lib/api';
import { errorMessage } from '../../lib/error-messages';
import { orgApi, useOrg } from '../org/useOrg';
import { weekParam, weekRange } from '../schedule/week';

export function ExportSection() {
  const org = useOrg();
  const [{ from: defaultFrom, to: defaultTo }] = useState(() => {
    const { days } = weekRange(weekParam(new Date(), org.timezone), org.timezone);
    return { from: days[0], to: days[6] };
  });
  const [from, setFrom] = useState(defaultFrom);
  const [to, setTo] = useState(defaultTo);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  async function download() {
    if (inFlight.current) return;
    if (!from || !to) {
      setError('Choose both a start and an end date.');
      return;
    }
    if (from > to) {
      setError('The end date is before the start date.');
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setError(null);
    let url: string | null = null;
    try {
      const { blob, filename } = await apiFetchBlob(
        orgApi(org, `/exports/shifts?from=${from}&to=${to}`),
      );
      const href = URL.createObjectURL(blob);
      url = href;
      const link = document.createElement('a');
      link.href = href;
      link.download = filename ?? `shifts-${from}-to-${to}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      // Revoke after the browser has started the download, and also when the click throws.
      if (url) {
        const done = url;
        setTimeout(() => URL.revokeObjectURL(done), 0);
      }
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="export-shifts" className="flex flex-col gap-4">
      <h2 id="export-shifts" className="text-lg font-semibold text-slate-900">
        Export shifts
      </h2>
      <div className="flex flex-wrap items-end gap-4">
        <div className="flex flex-col gap-2">
          <Label htmlFor="export-from">From</Label>
          <Input
            id="export-from"
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="export-to">To</Label>
          <Input id="export-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
        <Button type="button" disabled={busy} onClick={() => void download()}>
          Download CSV
        </Button>
      </div>
      <div aria-live="polite">
        {error && (
          <p role="alert" className="text-sm font-medium text-danger">
            {error}
          </p>
        )}
      </div>
    </section>
  );
}
