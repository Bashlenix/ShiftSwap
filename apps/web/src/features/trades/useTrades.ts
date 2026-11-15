import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ACTIVE_TRADE_STATUSES as ACTIVE_STATUS_LIST,
  type ShiftDto,
  type TradeDto,
  type TradeOptionDto,
  type TradeReviewDto,
  type TradeStatus,
} from '@shiftswap/shared';
import { useState } from 'react';
import { ApiError, apiFetch, apiSend } from '../../lib/api';
import { errorMessage, type ErrorMessageOptions } from '../../lib/error-messages';
import { partiesLabel } from './trade-copy';
import { orgApi, useOrg } from '../org/useOrg';

/** Statuses in which a trade still holds its two shifts. */
export const ACTIVE_TRADE_STATUSES: ReadonlySet<TradeStatus> = new Set(ACTIVE_STATUS_LIST);

/** What the viewer can do to an existing trade. `approve` / `reject` are manager-only. */
export type TradeAction = 'accept' | 'decline' | 'cancel' | 'approve' | 'reject';

export function useMyTrades() {
  const org = useOrg();
  return useQuery({
    queryKey: ['trades', org.organizationId, 'mine'],
    queryFn: () => apiFetch<TradeDto[]>(orgApi(org, '/trades?scope=mine')),
  });
}

/** Manager inbox: every active trade with a live recheck of both final schedules. */
export function useReviewTrades() {
  const org = useOrg();
  return useQuery({
    queryKey: ['trades', org.organizationId, 'review'],
    queryFn: () => apiFetch<TradeReviewDto[]>(orgApi(org, '/trades?scope=review')),
  });
}

export function useTrade(tradeId: string | undefined) {
  const org = useOrg();
  return useQuery({
    queryKey: ['trades', org.organizationId, 'one', tradeId],
    queryFn: () => apiFetch<TradeDto>(orgApi(org, `/trades/${tradeId}`)),
    enabled: tradeId !== undefined,
  });
}

/** Third query-key segment of the exchange options queries: `['trades', orgId, OPTIONS_KEY, shiftId]`. */
const OPTIONS_KEY = 'options';

/**
 * A 4xx is a definite answer (conflict, expired): retrying only delays it by seconds. 408 and
 * 429 only say "try again later", so they retry like a 5xx or a network error.
 */
function isFinalAnswer(err: unknown): boolean {
  return (
    err instanceof ApiError &&
    err.status >= 400 &&
    err.status < 500 &&
    ![408, 429].includes(err.status)
  );
}

export function useTradeOptions(shiftId: string) {
  const org = useOrg();
  return useQuery({
    queryKey: ['trades', org.organizationId, OPTIONS_KEY, shiftId],
    queryFn: () =>
      apiFetch<TradeOptionDto[]>(
        orgApi(org, `/trades/options?shiftId=${encodeURIComponent(shiftId)}`),
      ),
    retry: (failures, err) => !isFinalAnswer(err) && failures < 3,
  });
}

/** Shift id → id of the trade still waiting on someone that holds that shift. */
export function activeTradeByShift(trades: TradeDto[]): Map<string, string> {
  const held = new Map<string, string>();
  for (const t of trades) {
    if (!ACTIVE_TRADE_STATUSES.has(t.status)) continue;
    held.set(t.initiatorShift.id, t.id);
    held.set(t.counterpartyShift.id, t.id);
  }
  return held;
}

const NOTICES: Record<TradeAction, (t: TradeDto) => string> = {
  accept: () => 'Accepted. A manager still has to approve; your shifts do not change until then.',
  decline: (t) =>
    t.status === 'PENDING_MANAGER_APPROVAL'
      ? 'Agreement withdrawn. Nothing was swapped.'
      : 'Declined. Nothing was swapped.',
  cancel: () => 'Exchange withdrawn. Nothing was swapped.',
  approve: (t) => `Approved. ${partiesLabel(t)} have swapped shifts.`,
  reject: (t) => `Rejected the exchange between ${partiesLabel(t)}. Nothing was swapped.`,
};

/** Manager decisions name both people when the rules failed. */
const MANAGER_ACTIONS: ReadonlySet<TradeAction> = new Set(['approve', 'reject']);

/** POST path of a new exchange proposal (relative to the org API). */
export const PROPOSE_PATH = '/trades';

/**
 * A trade write. Whatever the outcome (including 409 TRADE_CONFLICT / VERSION_CONFLICT /
 * TRADE_EXPIRED and 422 TRADE_INELIGIBLE) trades, shifts and offers are refetched, so the screen
 * shows the real state and a failure never looks like a completed or given-away shift.
 * `onSuccess` runs after a successful write, e.g. to move focus to the feedback region.
 */
export function useTradeMutation(onSuccess?: () => void) {
  const org = useOrg();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const mutation = useMutation({
    mutationFn: (v: {
      path: string;
      body: unknown;
      notice: string;
      errorOpts?: ErrorMessageOptions;
    }) => apiSend<TradeDto>('POST', orgApi(org, v.path), v.body),
    onMutate: () => {
      setError(null);
      setNotice(null);
    },
    onSuccess: (_d, v) => {
      setNotice(v.notice);
      onSuccess?.();
    },
    onError: (err, v) => setError(errorMessage(err, v.errorOpts)),
    onSettled: async (data, _err, v) => {
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: ['trades'],
          predicate: (q) => q.queryKey[2] !== OPTIONS_KEY,
        }),
        // After a successful propose the shift is held, so its options now answer 409 and a
        // refetch would retry for seconds before the dialog can close. Mark them stale only;
        // the next open refetches. After a failure, refetch them so the dialog shows the truth.
        queryClient.invalidateQueries({
          queryKey: ['trades', org.organizationId, OPTIONS_KEY],
          refetchType: data && v.path === PROPOSE_PATH ? 'none' : 'active',
        }),
        queryClient.invalidateQueries({ queryKey: ['shifts'] }),
        queryClient.invalidateQueries({ queryKey: ['offers'] }),
      ]);
    },
  });
  const act = (trade: TradeDto, action: TradeAction) =>
    mutation.mutate({
      path: `/trades/${trade.id}/${action}`,
      body: { version: trade.version },
      notice: NOTICES[action](trade),
      errorOpts: {
        context: 'trade',
        parties: MANAGER_ACTIONS.has(action)
          ? { initiator: trade.initiatorName, counterparty: trade.counterpartyName }
          : undefined,
      },
    });
  return { error, notice, mutation, act };
}

/**
 * Opt a shift in or out of "open to exchange". The server returns the updated shift. Whatever
 * the outcome, shifts and the exchange options are refetched so both show the real state.
 */
export function useExchangeInterest(shiftId: string) {
  const org = useOrg();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const mutation = useMutation({
    mutationFn: (open: boolean) =>
      apiSend<ShiftDto>('PUT', orgApi(org, `/shifts/${shiftId}/exchange-interest`), { open }),
    onMutate: () => setError(null),
    onError: (err) => setError(errorMessage(err, { context: 'trade' })),
    onSettled: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['shifts'] }),
        queryClient.invalidateQueries({ queryKey: ['trades', org.organizationId, OPTIONS_KEY] }),
      ]);
    },
  });
  return { mutation, error };
}
