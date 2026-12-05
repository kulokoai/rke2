# Kuloko — Desktop App Distribution & Appliance Address: Design Brief

**Status: DRAFT, for Mub's decisions (D1–D7).** Nothing below is built except the QA stopgap in §7.
**Prepared 2026-10-07 · branch `temilson/ui-refresh-as-per-mikeR`.**

---

## 1. The problem

The Windows app ("Kuloko", the Tauri client under `windows-client/`) has to reach **this customer's** appliance. We don't know that appliance's address, or who signed its certificate, until the customer's network administrator decides. Every site will differ:

- **The address:** `https://kuloko.agency.internal`, `https://rag.ops.local:8443`, or a bare IP behind a firewall.
- **The certificate:** issued by the customer's own corporate certificate authority (CA), by Caddy's internal CA, or by a public CA.
- **Deployment:** some customers push software centrally with Group Policy, Intune or SCCM. Some let users install it themselves. Some sites are air-gapped.

So the app cannot ship with an address or a certificate built in. It needs one installer for every customer, configured at each site, and the configuration must not weaken the trust model. Right now the only way to point the app somewhere is a developer environment variable, or files an administrator puts in place by hand.

The design test still applies: **does a 5-user appliance need this?** Yes. Without it, no customer can install the client at all. The proposal adds no service, no container and no cloud dependency.

## 2. What exists today (verified in code)

| Fact | Where |
|---|---|
| **Where the address comes from:** `KULOKO_PREP_APPLIANCE_URL` (environment variable, wins), else `%PROGRAMDATA%\Kuloko\Prep\appliance-url.txt` | `windows-client/app/src-tauri/src/api_proxy.rs` `configured_appliance_url()` |
| **Which certificates the app trusts:** **only** the CA in `%PROGRAMDATA%\Kuloko\Prep\appliance-ca.pem`. It doesn't use the Windows trust store or a public root bundle (`rustls-tls-manual-roots`, on purpose) | `appliance/client.rs` `appliance_http()`, `Cargo.toml` |
| **https only:** the address must be `https://`, except a loopback address in debug builds | `ApiProxy::new` |
| **No updater, by design:** "An updater reaches a host that is not the appliance. Distribution is admin-controlled, served from the appliance (**G-12**)." | `Cargo.toml` (crates deliberately absent) |
| **No proxy, no redirects, no frontend network access.** The app talks to exactly one host. | `appliance_http()`, `api_proxy.rs` |
| **Installer:** NSIS, per-user, unsigned, with the WebView2 runtime bundled (offline installer) | `tauri.conf.json` |
| **The QA server needs a hosts-file entry:** it is reached as `query.rag.local:7443`, the name its certificate is issued for, so each tester needs that name mapped in their hosts file. | `local/start-kuloko-qa-server.ps1` |

G-12 already decides the direction: **the appliance serves the app, and the administrator controls distribution.** This brief turns that into a mechanism.

## 3. Proposal

### 3.1 One installer per release, never one per customer
The installer contains no address and no certificate, and it is the same file for every customer and every appliance. That keeps the code-signing story simple (D3) and means we never build or keep customer-specific binaries.

We ship **both** formats:
- **MSI**, for centrally managed deployment (Group Policy, Intune, SCCM). Public properties carry the configuration:
  `msiexec /i Kuloko.msi /qn APPLIANCE_URL=https://kuloko.agency.internal APPLIANCE_CA_FILE=\\share\kuloko-ca.pem`
- **The NSIS .exe,** for people installing it themselves.

### 3.2 One place each setting is read, in a fixed order
The app resolves the address and the CA from these sources; the **first one present wins**:

1. `KULOKO_PREP_APPLIANCE_URL` / `KULOKO_PREP_APPLIANCE_CA` — development only. The environment variable already exists; the CA one is new.
2. **Group Policy registry key** `HKLM\SOFTWARE\Policies\Kuloko\Desktop` (`ApplianceUrl`, `ApplianceCaPem`). This is the administrator's lever, set the way they set everything else. *New.*
3. `%PROGRAMDATA%\Kuloko\Prep\appliance-url.txt` + `appliance-ca.pem`, written by the MSI properties or by a connection file (3.3). *Exists.*
4. Nothing configured → a first-run **"Connect to your Kuloko appliance"** screen (3.4). *New.*

One function resolves this (the existing `configured_appliance_url()` and `configured_ca()`, extended); every caller reuses it, so there is one predicate rather than one per call site. Machine-wide settings (sources 2 and 3) beat anything a user enters, so an administrator's setting can't be overridden by a user.

### 3.3 The appliance serves its own download page and a connection file
`https://<appliance>/download`, which needs only a signed-in session, offers:
- **the installer** (MSI and .exe) for **this appliance's version**;
- **`<appliance-name>.kuloko-connection`**: a small JSON file the appliance generates, containing:
  ```json
  { "version": 1, "appliance_url": "https://kuloko.agency.internal",
    "ca_pem": "-----BEGIN CERTIFICATE-----...", "appliance_version": "0.1.0" }
  ```

**How the connection file is used:**
- The installer looks for a `.kuloko-connection` file next to itself and imports it.
- Failing that, the user opens the file on first run, or the first-run screen accepts it.

**Why the file is trustworthy:** the user downloaded it from the appliance over a connection their browser had already verified. The page is behind sign-in, so it carries no information an unauthenticated visitor could use. That beats the alternatives:
- typing an address, then accepting whatever certificate comes back ("trust on first use");
- asking a police user to compare certificate fingerprints by eye.

**The address the appliance gives out:** it needs to know how users reach it — one setting, `KULOKO_PUBLIC_URL` in `compose/.env`, set at install. It has to match the certificate's name anyway, so this isn't new information for the administrator to supply.

**Version match:** a client downloaded from the appliance is the appliance's own version. That prevents the version skew we hit on 2026-10-06, when a new UI talked to an old API.

### 3.4 First run with nothing configured
A plain screen with two options:
- **"Open connection file…"**, recommended; or
- **"Enter address"**, which then still needs a CA: a connection file, or a certificate the user chooses.

**Rule for D1:** the screen never offers "trust this certificate". Whatever the user enters is saved per user (`%APPDATA%`), and a machine-wide setting always beats it.

### 3.5 Updates (later, in the same direction)
Updates come from the appliance too:
- the client compares its version with `appliance_version` from `/api/dashboard/about`;
- when they differ, it says "This app is out of date — download the matching version from the Download page."

This is a link, not a self-updating app: the updater crate stays excluded, and G-12 holds. A silent in-app update is a separate decision (D6).

## 4. Decisions for Mub

| # | Decision | Recommendation | Why it matters |
|---|---|---|---|
| **D1** | **Which certificates to trust.** Today the app trusts only the configured CA. Many customers' appliances will carry a certificate from their corporate CA, which Windows already trusts. Should the app also accept certificates the Windows trust store accepts? | **Keep "configured CA only" as the default.** Add an explicit, administrator-only option (Group Policy `TrustWindowsStore=1`) for customers with a corporate CA. Users can never turn it on. | Accepting the Windows store means the app trusts hundreds of CAs it has no business trusting on an air-gapped network. That is the reasoning already written in `Cargo.toml`. Administrator-only keeps that decision with the customer's network owner. |
| **D2** | **The download page: its own container, or files the UI serves?** | **Served by the existing UI.** The installer files are copied into the UI image at release, and the page sits behind the session check. No new service, port or volume. | The design test: no container for a download link. The cost is a bigger UI image (about 150 MB with the bundled WebView2 runtime; under 20 MB if we rely on the runtime Windows 10/11 already have — D5). |
| **D3** | **Code signing.** | **Get a Kuloko Authenticode certificate (OV or EV) and sign every installer before any customer install.** | Customer IT won't push an unsigned MSI through Intune or SCCM. Every self-installing user sees a SmartScreen warning, which teaches police staff to click through warnings — the opposite of what we want. |
| **D4** | **Do we sign the connection file?** | **Not in v1.** The HTTPS download and the sign-in gate are its integrity. Revisit if files start being passed around by email. | A connection file emailed from user to user loses that guarantee. Signing it means building a signing key into the appliance — more than v1 needs. |
| **D5** | **Bundle WebView2, or rely on the runtime Windows already has?** | **Rely on what Windows has for the download-page installer; keep a bundled "offline" build for air-gapped sites.** | Windows 10/11 ship WebView2; the bundled copy makes the installer about 150 MB. Air-gapped sites can't download the runtime, so they need the bundled build. |
| **D6** | **Updates: a link to the download page, or a self-updating app?** | **A link only for now (3.5).** | A self-updating app needs the updater crate, which the code deliberately excludes (G-12), plus a release signing key. Defer it until there is a support model. |
| **D7** | **Per-user or per-machine install?** | **Per-machine for the MSI** (what centrally managed fleets expect); **per-user for the .exe** (no admin rights needed). | Group Policy and SCCM push per-machine installs. Users installing it themselves often have no admin rights. |

## 5. Explicitly not proposed

- **Customer-specific installers,** or any address or certificate built into the app.
- **A cloud download portal,** licence server or phone-home of any kind. Air-gapped sites must work.
- **Any "trust this certificate?" prompt.**
- **Fetching a CA over the network unauthenticated.** The QA server, for example, only sends its own certificate; trusting whatever the network hands over would defeat verification.
- **Editing the hosts file in production.** The QA stopgap (§7) does this only because the QA server has no DNS name; real sites have DNS.

## 6. Proposed work packages

Each WP follows the usual rhythm: confirm assumptions, build, checkpoint, regression, one commit.

| WP | Scope | Effort |
|---|---|---|
| **DIST-1** | **Configuration order (3.2):** Group Policy registry source, environment-variable CA, per-user source, one resolver. Plus a "Connected to …" line in About. | S |
| **DIST-2** | **Connection file:** format, import (installer hook and first-run screen), and validation (https only, PEM certificates only, refuse private keys). | M |
| **DIST-3** | **MSI build** with `APPLIANCE_URL` / `APPLIANCE_CA_FILE` properties, plus a silent-install test. | M |
| **DIST-4** | **Appliance side:** `KULOKO_PUBLIC_URL`; `/download` page (signed-in sessions only) serving the installers and a generated connection file; release step copying the installers into the UI image. | M |
| **DIST-5** | **Version check (3.5)** and an "out of date" banner linking to the download page. | S |
| **DIST-6** | **Code signing** in the release build. **Blocked on D3: needs the certificate.** | S once the certificate exists |

DIST-1 and DIST-2 are client-only and can start now. DIST-4 touches the appliance and waits on D2.

## 7. The QA stopgap (built 2026-10-07; retire it with DIST-2)

**What it is:** `windows-client/build-qa-installer.ps1` builds **"Kuloko QA"**, an installer pre-pointed at the QA server so the CEO can run the app without dev tools.

**What it does:**
- **Installs per-machine,** with one admin prompt.
- **Writes the configuration:** the QA address goes into `appliance-url.txt`, and the QA CA is added to `appliance-ca.pem` (appended to any existing bundle, never replacing it).
- **Edits the hosts file:** maps `query.rag.local` to the QA server, disabling (not deleting) any existing line for that name.
- **Uninstall reverses** the hosts change and the address.

The setup logic is in `windows-client/app/src-tauri/installer/qa/qa-setup.ps1`, layered onto the normal build by `tauri.qa.conf.json`.

**Known limitations, on purpose:**
- **Unsigned:** SmartScreen warns.
- **Workstation prep is off:** document preparation on the workstation needs the Docling environment, which the CEO's machine won't have. Everything else works.
- **The hosts-file edit is QA-only.**

It is a stopgap and should not become the pattern: it is exactly the per-customer installer §3.1 rules out.
