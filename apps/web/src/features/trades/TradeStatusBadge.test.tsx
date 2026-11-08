import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { TradeStatusBadge } from './TradeStatusBadge';

describe('TradeStatusBadge', () => {
  it.each([
    ['PROPOSED', 'Awaiting coworker'],
    ['PENDING_MANAGER_APPROVAL', 'Awaiting manager'],
    ['APPROVED', 'Completed'],
    ['INVALIDATED', 'Invalidated'],
  ] as const)('%s reads %s', (status, label) => {
    render(<TradeStatusBadge status={status} />);
    expect(screen.getByText(label)).toBeVisible();
  });
});
