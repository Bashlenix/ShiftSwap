import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ACTIVE_TRADE_STATUSES as ACTIVE_STATUS_LIST,
  type TradeDto,
  type TradeOptionDto,
  type TradeStatus,
} from '@shiftswap/shared';
import { useState } from 'react';
import { apiFetch, apiSend } from '../../lib/api';
import { errorMessage } from '../../lib/error-messages';
import { orgApi, useOrg } from '../org/useOrg';

/** Statuses in which a trade still holds its two shifts. */
export const ACTIVE_TRADE_STATUSES: ReadonlySet<TradeStatus> = new Set(ACTIVE_STATUS_LIST);

/** What the viewer can do to an existing trade. */
export type TradeAction = 'accept' | 'decline' | 'cancel';

export function useMyTrades() {
  const org = useOrg();
  return useQuery({
    queryKey: ['trades', org.organizationId, 'mine'],
    queryFn: () => apiFetch<TradeDto[]>(orgApi(org, '/trades?scope=mine')),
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

export function useTradeOptions(shiftId: string) {
  const org = useOrg();
  return useQuery({
    queryKey: ['trades', org.organizationId, 'options', shiftId],
    queryFn: () =>
      apiFetch<TradeOptionDto[]>(
        orgApi(org, `/trades/options?shiftId=${encodeURIComponent(shiftId)}`),
      ),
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

const NOTICES: Record<TradeAction, string> = {
  accept: 'Accepted. A manager still has to approve; your shifts do not change until then.',
  decline: 'Declined. Nothing was swapped.',
  cancel: 'Exchange withdrawn. Nothing was swapped.',
};

/**
 * A trade write. Whatever the outcome (including 409 TRADE_CONFLICT / VERSION_CONFLICT /
 * TRADE_EXPIRED and 422 TRADE_INELIGIBLE) trades and shifts are refetched, so the screen shows
 * the real state and a failure never looks like a completed or given-away shift.
 * `onSuccess` runs after a successful write, e.g. to move focus to the feedback region.
 */
export function useTradeMutation(onSuccess?: () => void) {
  const org = useOrg();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const mutation = useMutation({
    mutationFn: (v: { path: string; body: unknown; notice: string }) =>
      apiSend<TradeDto>('POST', orgApi(org, v.path), v.body),
    onMutate: () => {
      setError(null);
      setNotice(null);
    },
    onSuccess: (_d, v) => {
      setNotice(v.notice);
      onSuccess?.();
    },
    onError: (err) => setError(errorMessage(err)),
    onSettled: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['trades'] }),
        queryClient.invalidateQueries({ queryKey: ['shifts'] }),
      ]);
    },
  });
  const act = (trade: TradeDto, action: TradeAction) =>
    mutation.mutate({
      path: `/trades/${trade.id}/${action}`,
      body: { version: trade.version },
      notice: NOTICES[action],
    });
  return { error, notice, mutation, act };
}
