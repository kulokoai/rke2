"use client";

import { useEffect, useState } from "react";
import {
  appVersion,
  desktopVersion,
  formatBuildDate,
  formatVersion,
  isPreRelease,
  uiBuild
} from "@/lib/version";
import { getApplianceAbout, type ApplianceAbout } from "@/lib/api/systemStatus";
import { applianceAddress } from "@/lib/applianceAddress";
import { ApiError } from "@/lib/api/controlPlane";

interface AboutModalProps {
  open: boolean;
  onClose: () => void;
}

/** UI-08: say WHY the appliance's version is unknown — "Couldn't check" alone
 *  sent QA nowhere. A 404 means the appliance predates the About endpoint,
 *  i.e. it is older than this interface: that is the actionable answer. */
function aboutFailureText(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 404) {
      return "Not reported: the appliance is running older software than this app. Ask your administrator to update it.";
    }
    return `Couldn't check (the appliance answered ${err.status}).`;
  }
  return "Couldn't check: the appliance didn't answer.";
}

export function AboutModal({ open, onClose }: AboutModalProps) {
  const [about, setAbout] = useState<ApplianceAbout | null>(null);
  const [aboutFailure, setAboutFailure] = useState<string | null>(null);
  const [address, setAddress] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setAboutFailure(null);
    getApplianceAbout()
      .then((d) => {
        if (alive) setAbout(d);
      })
      .catch((err: unknown) => {
        if (alive) setAboutFailure(aboutFailureText(err));
      });
    void applianceAddress().then((a) => {
      if (alive) setAddress(a);
    });
    return () => {
      alive = false;
    };
  }, [open]);

  // UI-02: Escape closes, like every other dialog.
  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;
  const versionString = formatVersion();
  const preRelease = isPreRelease();
  const uiBuiltAt = formatBuildDate(uiBuild.date);
  const apiBuild = about?.build ?? null;
  const apiBuiltAt = formatBuildDate(apiBuild?.date);

  return (
    <div className="overlayBackdrop" onClick={onClose}>
      <div
        className="workspaceModal aboutModal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="aboutModalTitle"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="workspaceModalHeader">
          <h3 id="aboutModalTitle">About Kuloko</h3>
          <button type="button" onClick={onClose} aria-label="Close about dialog">
            ✕
          </button>
        </div>

        <div className="aboutBody">
          <p className="aboutTagline">On-prem AI appliance for privacy-regulated workloads.</p>

          <dl className="aboutDetails">
            <div>
              <dt>Version</dt>
              <dd>
                <code>{versionString}</code>
                {preRelease ? <span className="aboutBadge">pre-release</span> : null}
              </dd>
            </div>
            {/* UI-08: the release number moves rarely; the build id and date
                change with every build, so two deployments can be told apart. */}
            <div>
              <dt>Build</dt>
              <dd className="aboutStack">
                <span>
                  <code>{appVersion.build}</code>
                  {uiBuild.id ? (
                    <>
                      {" · "}
                      <code data-testid="about-ui-build-id">{uiBuild.id}</code>
                    </>
                  ) : null}
                </span>
                <span className="aboutMuted">
                  {uiBuiltAt ? `Built ${uiBuiltAt}` : "Development build (not stamped)"}
                </span>
              </dd>
            </div>
            <div>
              <dt>Release line</dt>
              <dd>
                <code>
                  {appVersion.major}.{appVersion.minor}
                </code>
              </dd>
            </div>
            {desktopVersion ? (
              <div>
                <dt>Desktop app</dt>
                <dd>
                  <code>v{desktopVersion}</code>
                </dd>
              </div>
            ) : null}
            {/* SYS-29: the appliance's own version — the UI and API can
                differ after a partial update — and who to call. */}
            <div>
              <dt>Appliance API version</dt>
              <dd className="aboutStack">
                {about ? (
                  <>
                    <span>
                      <code>{about.api_version}</code>
                      {typeof about.api_level === "number" ? (
                        <span className="aboutMuted"> · API level {about.api_level}</span>
                      ) : null}
                    </span>
                    {apiBuild?.id ? (
                      <span className="aboutMuted">
                        Build <code data-testid="about-api-build-id">{apiBuild.id}</code>
                        {apiBuiltAt ? ` · built ${apiBuiltAt}` : ""}
                      </span>
                    ) : null}
                  </>
                ) : aboutFailure ? (
                  <span data-testid="about-api-failure">{aboutFailure}</span>
                ) : (
                  "Checking…"
                )}
              </dd>
            </div>
            {/* Which box this is — QA's first question. In the desktop app
                the page's origin is the app, not the appliance. */}
            {address ? (
              <div>
                <dt>Appliance address</dt>
                <dd>
                  <code data-testid="about-appliance-address">{address}</code>
                </dd>
              </div>
            ) : null}
            {about?.support_contact ? (
              <div>
                <dt>Support</dt>
                <dd>{about.support_contact}</dd>
              </div>
            ) : null}
          </dl>

          <p className="aboutFootnote">
            Quote the version, build, appliance and address lines when you contact support.
          </p>
        </div>
      </div>
    </div>
  );
}
