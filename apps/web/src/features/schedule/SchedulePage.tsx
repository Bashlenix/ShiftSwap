import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  RULE_LABELS,
  type MemberDto,
  type ShiftDto,
  type ShiftWriteResponse,
  type SkillDto,
} from '@shiftswap/shared';
import { useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import { Feedback } from '../../components/Feedback';
import { Button } from '../../components/ui/button';
import { PageHeader } from '../../components/ui/page-header';
import { Table, TableCaption, TD, TH, THead, TR } from '../../components/ui/table';
import { apiFetch, apiSend } from '../../lib/api';
import { errorMessage } from '../../lib/error-messages';
import { cn } from '../../lib/utils';
import { orgApi, useOrg } from '../org/useOrg';
import { useSkillNames } from '../org/useSkillNames';
import { movePatch } from './move';
import { ShiftDialog, type ShiftDialogResult } from './ShiftDialog';
import { dayKey, isWeekParam, localParts, shiftWeek, weekParam, weekRange } from './week';

const UNASSIGNED = 'unassigned';
const weekLink =
  'inline-flex h-11 items-center gap-1 rounded-lg border border-control bg-surface px-3 text-sm font-medium text-slate-900 hover:bg-slate-100';

export function SchedulePage() {
  const org = useOrg();
  if (org.accessLevel === 'EMPLOYEE') return <p>Only managers can see this page.</p>;
  return <ScheduleGrid />;
}

function ScheduleGrid() {
  const org = useOrg();
  const skillNames = useSkillNames();
  const [params] = useSearchParams();
  const requested = params.get('week');
  const week = isWeekParam(requested) ? requested : weekParam(new Date(), org.timezone);
  const range = weekRange(week, org.timezone);
  const from = range.from.toISOString();
  const to = range.to.toISOString();

  const queryClient = useQueryClient();
  const [dialog, setDialog] = useState<{
    shift: ShiftDto | null;
    date?: string;
    assignee?: string | null;
  } | null>(null);
  // Drag and drop: the shift being dragged, the cell under it, and a move in flight.
  const [dragging, setDragging] = useState<ShiftDto | null>(null);
  const [dropCell, setDropCell] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const feedbackRef = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);
  const focusFeedback = useRef(false);

  const members = useQuery({
    queryKey: ['members', org.organizationId],
    queryFn: () => apiFetch<MemberDto[]>(orgApi(org, '/members')),
  });
  const skills = useQuery({
    queryKey: ['skills', org.organizationId],
    queryFn: () => apiFetch<SkillDto[]>(orgApi(org, '/skills')),
    staleTime: 5 * 60_000,
  });
  const weekKey = ['shifts', org.organizationId, 'week', week];
  const shifts = useQuery({
    queryKey: weekKey,
    queryFn: () =>
      apiFetch<ShiftDto[]>(
        orgApi(org, `/shifts?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
      ),
  });

  function openDialog(shift: ShiftDto | null, date?: string, assignee?: string | null) {
    opener.current = document.activeElement;
    setError(null);
    setNotice(null);
    setDialog({ shift, date, assignee });
  }

  function endDrag() {
    setDragging(null);
    setDropCell(null);
  }

  async function moveShift(shift: ShiftDto, assignee: string | null, day: string) {
    const patch = movePatch(shift, day, assignee, org.timezone);
    if (!patch || moving) return;
    setMoving(true);
    setError(null);
    setNotice(null);
    // Show it in the new cell right away; the refetch below corrects it if the API says no.
    queryClient.setQueryData<ShiftDto[]>(weekKey, (old) =>
      old?.map((s) => (s.id === shift.id ? { ...s, ...patch } : s)),
    );
    try {
      const saved = await apiSend<ShiftWriteResponse>('PATCH', orgApi(org, `/shifts/${shift.id}`), {
        ...patch,
        version: shift.version,
      });
      setNotice(
        saved.warnings.length > 0
          ? `Shift moved. Heads-up: ${saved.warnings.map((w) => RULE_LABELS[w] ?? w).join(', ')} (company policy check)`
          : 'Shift moved.',
      );
    } catch (err) {
      // Only blame the person when the move actually changed who works it.
      const assigning = patch.assignedMembershipId !== undefined;
      setError(errorMessage(err, assigning ? { context: 'shift-assign' } : {}));
    } finally {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['shifts'] }),
        queryClient.invalidateQueries({ queryKey: ['offers'] }),
        queryClient.invalidateQueries({ queryKey: ['trades'] }),
      ]);
      setMoving(false);
    }
  }

  function closeDialog(result?: ShiftDialogResult) {
    focusFeedback.current = !!(result?.notice || result?.error);
    setNotice(result?.notice ?? null);
    setError(result?.error ?? null);
    setDialog(null);
  }

  // `assignee` is what a shift in this row is assigned to (null = the Unassigned row).
  const rows: { id: string; name: string; assignee: string | null }[] = [
    ...(members.data ?? []).map((m) => ({ id: m.id, name: m.displayName, assignee: m.id })),
    { id: UNASSIGNED, name: 'Unassigned', assignee: null },
  ];
  const byCell = new Map<string, ShiftDto[]>();
  for (const s of [...(shifts.data ?? [])].sort((a, b) => a.startAt.localeCompare(b.startAt))) {
    const key = `${s.assignedMembershipId ?? UNASSIGNED}|${dayKey(s.startAt, org.timezone)}`;
    byCell.set(key, [...(byCell.get(key) ?? []), s]);
  }

  const dayHeader = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
  const dayLabel = (key: string) => dayHeader.format(new Date(`${key}T12:00:00Z`));
  const caption = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date(`${range.days[0]}T12:00:00Z`));

  return (
    <section aria-labelledby="schedule-heading" className="flex flex-col gap-4">
      <PageHeader
        id="schedule-heading"
        title="Schedule"
        actions={
          <>
            <nav aria-label="Week" className="flex items-center gap-2">
              <Link to={`?week=${shiftWeek(week, -1, org.timezone)}`} className={weekLink}>
                <ChevronLeft aria-hidden="true" className="size-4" />
                Previous week
              </Link>
              <Link to={`?week=${shiftWeek(week, 1, org.timezone)}`} className={weekLink}>
                Next week
                <ChevronRight aria-hidden="true" className="size-4" />
              </Link>
            </nav>
            <Button onClick={() => openDialog(null, range.days[0])}>
              <Plus aria-hidden="true" />
              New shift
            </Button>
          </>
        }
      />
      <p className="text-sm text-muted">
        Drag a shift to another day or person to move it (shifts with an open offer: open them to
        edit). Double-click an empty spot to add a shift there, or use “New shift”.
      </p>
      <Feedback error={error} notice={notice} containerRef={feedbackRef} />
      {(members.isError || shifts.isError) && (
        <p role="alert">Could not load the schedule. Please try again.</p>
      )}
      {(members.isPending || shifts.isPending) && <p>Loading…</p>}
      {members.data && shifts.data && (
        <Table className="min-w-[56rem] table-fixed">
          <TableCaption>Week of {caption}</TableCaption>
          <THead>
            <TR>
              <TH className="w-32">Team member</TH>
              {range.days.map((d) => (
                <TH key={d}>{dayLabel(d)}</TH>
              ))}
            </TR>
          </THead>
          <tbody>
            {rows.map((row) => (
              <TR key={row.id} className="align-top">
                <TH scope="row">{row.name}</TH>
                {range.days.map((d) => {
                  const cell = `${row.id}|${d}`;
                  return (
                    <TD
                      key={d}
                      className={cn(
                        'p-1.5 align-top',
                        dropCell === cell &&
                          'bg-indigo-50 outline-2 -outline-offset-2 outline-brand',
                      )}
                      onDoubleClick={(e) => {
                        // A double-click on a shift opens that shift (its own click); not a new one.
                        if ((e.target as Element).closest('button')) return;
                        openDialog(null, d, row.assignee);
                      }}
                      onDragOver={(e) => {
                        if (!dragging) return;
                        e.preventDefault();
                        e.dataTransfer.dropEffect = 'move';
                        if (dropCell !== cell) setDropCell(cell);
                      }}
                      onDragLeave={(e) => {
                        if (!e.currentTarget.contains(e.relatedTarget as Node | null))
                          setDropCell((c) => (c === cell ? null : c));
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        const shift = dragging;
                        endDrag();
                        if (shift) void moveShift(shift, row.assignee, d);
                      }}
                    >
                      <div className="flex min-h-12 flex-col gap-1">
                        {(byCell.get(cell) ?? []).map((s) => {
                          const t0 = localParts(s.startAt, org.timezone).time;
                          const t1 = localParts(s.endAt, org.timezone).time;
                          const skillText =
                            s.requiredSkillIds.length > 0 ? skillNames(s.requiredSkillIds) : null;
                          return (
                            <button
                              key={s.id}
                              type="button"
                              // A shift with an open offer stays put: moving it would silently
                              // cancel or re-check that offer. Edit it in the dialog instead.
                              draggable={!moving && !s.openOfferId}
                              onDragStart={(e) => {
                                e.dataTransfer.setData('text/plain', s.id);
                                e.dataTransfer.effectAllowed = 'move';
                                setDragging(s);
                              }}
                              onDragEnd={endDrag}
                              onClick={() => openDialog(s)}
                              className={cn(
                                'w-full rounded-lg border border-control bg-surface p-1.5 text-left text-xs hover:bg-indigo-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
                                !s.openOfferId && 'cursor-grab active:cursor-grabbing',
                                dragging?.id === s.id && 'opacity-50',
                              )}
                            >
                              {`${t0}–${t1}`}
                              {skillText && ` · ${skillText}`}
                              {s.openOfferId && (
                                <span className="mt-1 block w-fit rounded-full border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 font-medium text-brand-strong">
                                  {s.assignedMembershipId ? 'Offered' : 'Open shift'}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </TD>
                  );
                })}
              </TR>
            ))}
          </tbody>
        </Table>
      )}
      <ShiftDialog
        open={dialog !== null}
        shift={dialog?.shift ?? null}
        defaultDate={dialog?.date ?? range.days[0]}
        defaultAssignee={dialog?.assignee ?? null}
        members={members.data ?? []}
        skills={skills.data ?? []}
        onClose={closeDialog}
        onAfterClose={() => {
          if (focusFeedback.current) feedbackRef.current?.focus();
          else if (opener.current instanceof HTMLElement && opener.current.isConnected)
            opener.current.focus();
          focusFeedback.current = false;
        }}
      />
    </section>
  );
}
