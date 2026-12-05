/**
 * The route table — one entry per page in `ui/src/app`, rendering that page's
 * own component. The pages are imported, not re-written: a change to a
 * screen in ui/ is a change here on the next build.
 *
 * Three pages cannot be imported as-is because they are async SERVER
 * components (they await `params`/`searchParams`): login and
 * `dashboard/[id]`. Their wrappers below render the same client components
 * with the same markup.
 */

import type { ComponentType } from "react";

import { describeConnection, useApplianceIdentity } from "@/components/chrome/ConnectionBadge";

import AdminAuditPage from "@/app/admin/audit/page";
import AdminCaseTypesPage from "@/app/admin/case-types/page";
import AdminOrganisationPage from "@/app/admin/organisation/page";
import SetupPage from "@/app/setup/page";
import MyCasesPage from "@/app/cases/page";
import CustodianPage from "@/app/custodian/page";
import AdminCompartmentsPage from "@/app/admin/compartments/page";
import AdminConnectionsPage from "@/app/admin/connections/page";
import AdminGroupsPage from "@/app/admin/groups/page";
import AdminModelsPage from "@/app/admin/models/page";
import AdminUsersPage from "@/app/admin/users/page";
import AgentsPage from "@/app/agents/page";
import AppliancePage from "@/app/appliance/page";
import ChatPage from "@/app/chat/page";
import UploadPage from "@/app/documents/page";
import DataPage from "@/app/data/page";
import InventoryPage from "@/app/inventory/page";
import FacesPage from "@/app/faces/page";
import HomePage from "@/app/page";
import ProfilePage from "@/app/profile/page";
import PromptBuilderPage from "@/app/prompts/builder/page";
import PromptsPage from "@/app/prompts/page";
import WorkflowsPage from "@/app/workflows/page";
import { AppSidebarShell } from "@/components/layout/AppSidebarShell";
import { GeneratedDashboardPage } from "@/components/dashboard/GeneratedDashboardPage";
import { CasePage } from "@/components/cases/CasePage";
import { LoginForm } from "@/components/auth/LoginForm";
import { OrganisationLine } from "@/components/auth/OrganisationLine";
import Image from "./next/image";

const STATIC: Record<string, ComponentType> = {
  "/": HomePage,
  "/chat": ChatPage,
  "/documents": UploadPage,
  // Merge of inventory: Mike Rosen's Inventory, Data and Connections screens.
  "/inventory": InventoryPage,
  "/data": DataPage,
  // WP-F0D: was missing, so the Faces nav item silently bounced home. Interim
  // until the Faces lens in Chat replaces the page (UX plan §3).
  "/faces": FacesPage,
  "/agents": AgentsPage,
  "/workflows": WorkflowsPage,
  "/prompts": PromptsPage,
  "/prompts/builder": PromptBuilderPage,
  "/profile": ProfilePage,
  "/appliance": AppliancePage,
  "/admin/users": AdminUsersPage,
  "/admin/groups": AdminGroupsPage,
  "/admin/compartments": AdminCompartmentsPage,
  "/admin/connections": AdminConnectionsPage,
  "/admin/models": AdminModelsPage,
  "/admin/audit": AdminAuditPage,
  "/admin/case-types": AdminCaseTypesPage,
  "/admin/organisation": AdminOrganisationPage,
  "/setup": SetupPage,
  "/cases": MyCasesPage,
  "/custodian": CustodianPage,
};

export type Match =
  | { kind: "page"; Page: ComponentType }
  | { kind: "dashboard"; id: string }
  | { kind: "case"; handle: string }
  | { kind: "login" }
  | { kind: "notFound" };

export function match(pathname: string): Match {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === "/login") return { kind: "login" };
  const page = STATIC[path];
  if (page) return { kind: "page", Page: page };
  const dash = /^\/dashboard\/([^/]+)$/.exec(path);
  if (dash) return { kind: "dashboard", id: decodeURIComponent(dash[1]) };
  // WP-AC5b: ui/src/app/cases/[handle] is an async server page; same idiom.
  const kase = /^\/cases\/([^/]+)$/.exec(path);
  if (kase) return { kind: "case", handle: decodeURIComponent(kase[1]) };
  return { kind: "notFound" };
}

export function DashboardRoute({ id }: { id: string }) {
  return (
    <AppSidebarShell>
      <GeneratedDashboardPage dashboardId={id} />
    </AppSidebarShell>
  );
}

export function CaseRoute({ handle }: { handle: string }) {
  return (
    <AppSidebarShell>
      <CasePage handle={handle} />
    </AppSidebarShell>
  );
}

/** ui/src/app/login/page.tsx, minus the server-side `await searchParams`. */
export function LoginRoute({ search }: { search: string }) {
  const params = new URLSearchParams(search);
  const callbackUrl = params.get("callbackUrl") || "/";
  return (
    <div className="k-login-screen">
      <div
        className="k-login-bg-orb"
        style={{ width: 500, height: 500, background: "#3A7BD5", top: -150, right: -100 }}
      />
      <div
        className="k-login-bg-orb"
        style={{ width: 400, height: 400, background: "#C9A227", bottom: -100, left: -80 }}
      />
      <div className="k-login-card">
        <div className="k-login-logo">
          <Image
            src="/kuloko-logo.png"
            alt="Kuloko AI Foundry"
            width={200}
            height={64}
            style={{ objectFit: "contain" }}
            unoptimized
            priority
          />
        </div>
        <div className="k-login-title">Kuloko AI Foundry</div>
        <OrganisationLine />
        <div className="k-login-sub">Sign in to your appliance</div>
        <LoginForm callbackUrl={callbackUrl} sessionExpired={params.get("reason") === "session"} />
        <div className="k-login-footer">Kuloko AI Foundry · Air-Gapped Appliance</div>
        <ConnectionLine />
      </div>
    </div>
  );
}

/** Which appliance you are signing in to, and which app — shown before
 *  sign-in, where the About box can't be reached. For QA and support. */
function ConnectionLine() {
  const identity = useApplianceIdentity();
  return (
    <div
      className="k-login-footer"
      data-testid="login-connection-line"
      title={identity.address ?? undefined}
      // Brighter than the footer's tagline: QA reads this line, so it must be legible.
      style={{ marginTop: 6, color: "rgba(255, 255, 255, 0.7)" }}
    >
      {describeConnection(identity)}
    </div>
  );
}
