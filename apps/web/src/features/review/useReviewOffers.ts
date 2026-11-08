import { useQuery } from '@tanstack/react-query';
import type { OfferSummaryDto } from '@shiftswap/shared';
import { apiFetch } from '../../lib/api';
import { orgApi, useOrg } from '../org/useOrg';

/** Open give-away offers a manager may decide on. Shared by the offer list and the inbox. */
export function useReviewOffers() {
  const org = useOrg();
  return useQuery({
    queryKey: ['offers', org.organizationId, 'review'],
    queryFn: () => apiFetch<OfferSummaryDto[]>(orgApi(org, '/offers?scope=review')),
  });
}
