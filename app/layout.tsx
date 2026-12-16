import type { Metadata } from "next";
import "./globals.css";
import { AppShell } from "./components/AppShell";
import { PortfolioPresenceProvider } from "./components/PortfolioPresence";
import { WorkspaceStateProvider } from "./components/WorkspaceState";

export const metadata: Metadata = {
  title: "NiveshLens — Own your stocks with open eyes",
  description:
    "AI portfolio risk checkup and citation-backed earnings radar for Indian retail investors. Zero stock tips, zero guesswork.",
};

/**
 * Applies the saved theme before the first paint so a dark-first workspace
 * never flashes light (or vice versa) while React hydrates. Dark is the
 * default when nothing has been saved yet.
 */
const THEME_BOOT = `(function(){try{var t=localStorage.getItem("nivesh-theme");if(t!=="light"&&t!=="dark"){t="dark";}document.documentElement.dataset.theme=t;}catch(e){document.documentElement.dataset.theme="dark";}})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme="dark" suppressHydrationWarning>
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap"
          rel="stylesheet"
        />
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT }} />
      </head>
      <body className="min-h-screen antialiased">
        <PortfolioPresenceProvider>
          <WorkspaceStateProvider>
            <AppShell>{children}</AppShell>
          </WorkspaceStateProvider>
        </PortfolioPresenceProvider>
      </body>
    </html>
  );
}
