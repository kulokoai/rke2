import type { Metadata } from "next";
import "./globals.css";
// Phase 1b: fonts are SELF-HOSTED (public/fonts + @font-face in the theme).
// next/font/google fetched Manrope from Google at image-build time — a
// no-egress violation on the appliance. --font-ui now resolves from the
// theme's :root with the same self-hosted Manrope faces, so unmigrated
// screens render identically.
import "../styles/kuloko-theme.css";
// WP-UX6-β/γ: the token source and the four primitives. Imported LAST so
// the app-wide :focus-visible rule and the k-ui-* primitives win over the
// legacy vocabulary they are progressively replacing (UX6-ε).
import "../styles/kuloko-tokens.css";
import "../styles/kuloko-primitives.css";
import "../styles/kuloko-os-chrome.css";
import "../styles/kuloko-sidebar-chrome.css";
import "../styles/kuloko-admin-panes.css";
import "../styles/kuloko-chat.css";
// UI gap audit: one stylesheet per area, so parallel work never collides.
import "../styles/gap-users.css";
import "../styles/gap-groups.css";
import "../styles/gap-compartments-audit.css";
import "../styles/kuloko-cases.css";
import "../styles/gap-documents.css";
import "../styles/gap-chat.css";
import "../styles/gap-prompts.css";
import "../styles/gap-workflows.css";
import "../styles/gap-system.css";
// Narrow windows: stacked tables and single-scroll panes. Last, so it wins.
import "../styles/kuloko-responsive.css";
import { AuthSessionProvider } from "@/components/providers/AuthSessionProvider";

export const metadata: Metadata = {
  title: "CXO AI by Kuloko",
  description: "AI-powered document search and analysis",
  icons: {
    icon: "/favicon.png",
    shortcut: "/favicon.png",
    apple: "/favicon.png"
  }
};

export default function RootLayout({
  children
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>
        <AuthSessionProvider>
          {children}
        </AuthSessionProvider>
      </body>
    </html>
  );
}
