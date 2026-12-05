import { AppSidebarShell } from "@/components/layout/AppSidebarShell";
import { IngestPanel } from "@/components/upload/IngestPanel";

// WP6: uploads go through the authenticated gateway (/api/ingest/upload);
// the old UploadShell + Document state board (SQLite-backed) is Phase 1.
export default function UploadPage() {
  return (
    <AppSidebarShell>
      <IngestPanel />
    </AppSidebarShell>
  );
}
