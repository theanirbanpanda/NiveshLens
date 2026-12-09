import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";
import { SaveReportButton } from "./save-report-button";

export const metadata: Metadata = {
  title: "NiveshLens — Own your stocks with open eyes",
  description:
    "AI portfolio risk checkup and citation-backed earnings radar for Indian retail investors. Zero stock tips, zero guesswork.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="dark">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap"
          rel="stylesheet"
        />
      </head>
      <body className="min-h-screen bg-[#0B0F14] text-slate-100 antialiased">
        <header className="sticky top-0 z-40 border-b border-white/10 bg-[#0B0F14]/85 backdrop-blur">
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
            <Link href="/" className="flex min-w-0 items-center gap-2">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-emerald-400/30 bg-emerald-400/10 text-xs font-semibold text-emerald-400">
                NL
              </span>
              <span className="truncate text-base font-semibold tracking-tight text-slate-100">
                NiveshLens
              </span>
            </Link>
            <nav className="flex shrink-0 items-center gap-2 text-sm sm:gap-4">
              <Link href="/" className="hidden text-slate-400 transition hover:text-slate-100 sm:block">
                Portfolio
              </Link>
              <Link
                href="/evals"
                className="rounded-full border border-white/10 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-emerald-400/40 hover:text-emerald-400"
              >
                Eval &amp; Trust Proof
              </Link>
              <span className="block">
                <SaveReportButton />
              </span>
            </nav>
          </div>
        </header>

        <main className="mx-auto max-w-6xl px-4 pb-20 sm:px-6">{children}</main>

        <footer className="border-t border-white/10 px-4 py-8 sm:px-6">
          <div className="mx-auto max-w-6xl space-y-2 text-xs leading-relaxed text-slate-500">
            <p>
              NiveshLens is a research and education tool. It is not a SEBI-registered investment adviser and
              does not provide buy, sell or hold recommendations, target prices or return projections.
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
