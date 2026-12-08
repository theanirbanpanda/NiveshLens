import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";

export const metadata: Metadata = {
  title: "NiveshLens — Own your stocks with open eyes",
  description:
    "AI portfolio risk checkup and citation-backed earnings radar for Indian retail investors. Zero stock tips, zero guesswork.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">
        <header className="border-b border-[var(--line)] bg-[var(--paper)]/90 backdrop-blur">
          <div className="mx-auto flex max-w-5xl items-center justify-between px-5 py-4">
            <Link href="/" className="flex items-baseline gap-2">
              <span className="text-lg font-semibold tracking-tight">NiveshLens</span>
              <span className="hidden text-xs text-[var(--muted)] sm:inline">Own your stocks with open eyes.</span>
            </Link>
            <nav className="flex items-center gap-5 text-sm">
              <Link href="/" className="text-[var(--ink)] hover:text-[var(--accent)]">
                Portfolio
              </Link>
              <Link href="/evals" className="text-[var(--muted)] hover:text-[var(--accent)]">
                Evals
              </Link>
            </nav>
          </div>
        </header>
        <main className="mx-auto max-w-5xl px-5 pb-24">{children}</main>
        <footer className="border-t border-[var(--line)] px-5 py-8">
          <div className="mx-auto max-w-5xl space-y-2 text-xs leading-relaxed text-[var(--muted)]">
            <p>
              NiveshLens is a research and education tool. It is not a SEBI-registered investment adviser
              and does not provide buy, sell or hold recommendations, target prices or return projections.
            </p>
            <p>
              Every quote is verified character-for-character against the NSE earnings-call transcript shown
              beside it. All rupee figures are deterministic arithmetic on your own uploaded file.
            </p>
          </div>
        </footer>
      </body>
    </html>
  );
}
