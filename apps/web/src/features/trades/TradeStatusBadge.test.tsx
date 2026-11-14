import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { TradeStatusBadge } from './TradeStatusBadge';

describe('TradeStatusBadge', () => {
  it.each([
    ['PROPOSED', 'Awaiting coworker'],
    ['PENDING_MANAGER_APPROVAL', 'Awaiting manager'],
    ['APPROVED', 'Completed'],
    ['INVALIDATED', 'No longer valid'],
  ] as const)('%s reads %s', (status, label) => {
    render(<TradeStatusBadge status={status} />);
    expect(screen.getByText(label)).toBeVisible();
  });

  it('tells the colleague who has to answer that it is their turn', () => {
    render(<TradeStatusBadge status="PROPOSED" needsYou />);
    expect(screen.getByText('Needs your answer')).toBeVisible();
  });
});
