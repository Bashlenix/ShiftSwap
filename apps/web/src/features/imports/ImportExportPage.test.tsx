import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MANAGER_ORG, renderWithOrg, TEST_ORG } from '../../test-utils';
import { ImportExportPage } from './ImportExportPage';

describe('ImportExportPage', () => {
  it('tells employees the page is for managers', () => {
    renderWithOrg(<ImportExportPage />, TEST_ORG);
    expect(screen.getByText('Only managers can see this page.')).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Import / Export' })).toBeNull();
  });

  it('shows all three sections to managers', () => {
    renderWithOrg(<ImportExportPage />, MANAGER_ORG);
    expect(screen.getByRole('heading', { level: 1, name: 'Import / Export' })).toBeVisible();
    for (const h of ['Import members', 'Import shifts', 'Export shifts'])
      expect(screen.getByRole('heading', { name: h })).toBeVisible();
    expect(screen.getAllByLabelText('CSV file')).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'Download member template' })).toBeVisible();
  });
});
