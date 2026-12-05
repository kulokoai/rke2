import Image from "next/image";
import { LoginForm } from "@/components/auth/LoginForm";
import { OrganisationLine } from "@/components/auth/OrganisationLine";

/** Phase 1b restyle — wireframe `s-login` (navy screen, blurred blue/gold
 * orbs, frosted card). Visual only: auth flow, routes and enforcement are
 * exactly WP6's. */
export default function LoginPage({
  searchParams
}: {
  searchParams?: Promise<{ callbackUrl?: string; reason?: string }>;
}) {
  const callbackUrlPromise = searchParams ?? Promise.resolve({});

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
        <LoginPageContent callbackUrlPromise={callbackUrlPromise} />
        <div className="k-login-footer">Kuloko AI Foundry · Air-Gapped Appliance</div>
      </div>
    </div>
  );
}

async function LoginPageContent({
  callbackUrlPromise
}: {
  callbackUrlPromise: Promise<{ callbackUrl?: string; reason?: string }>;
}) {
  const params = await callbackUrlPromise;
  const callbackUrl = params.callbackUrl || "/";
  // WP-UX1 (UX1-ε): the global 401 interceptor lands here with
  // reason=session — say so, instead of an unexplained bounce.
  return <LoginForm callbackUrl={callbackUrl} sessionExpired={params.reason === "session"} />;
}
