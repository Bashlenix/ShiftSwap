import { PageHeader } from '../../components/ui/page-header';
import { useOrg } from '../org/useOrg';
import { ExportSection } from './ExportSection';
import { ImportSection } from './ImportSection';

export function ImportExportPage() {
  const org = useOrg();
  if (org.accessLevel === 'EMPLOYEE') return <p>Only managers can see this page.</p>;
  return (
    <div className="flex flex-col gap-8">
      <PageHeader title="Import / Export" />
      <ImportSection entity="members" />
      <ImportSection entity="shifts" />
      <ExportSection />
    </div>
  );
}
