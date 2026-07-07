import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { Sidebar } from "@/components/sidebar";
import { CommandPalette } from "@/components/command-palette";
import { AssistantPanel } from "@/components/assistant/panel";
import { ThemeSync } from "@/components/theme-sync";
import { THEME_BOOT_SCRIPT } from "@/lib/theme";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: { default: "DealDigga — Acquisition OS", template: "%s · DealDigga" },
  description:
    "DealDigga digs up acquisition targets: scan public registries worldwide, score companies on buy-box fit and likelihood to sell, research them with AI, and run your acquisition pipeline.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      data-theme="dark"
      // The boot script may flip data-theme to the persisted "light" before
      // hydration — tell React to accept the DOM (§4.1 no-flash boot).
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <head>
        {/* Applies the persisted theme before first paint (ux charter §4.1;
            Next.js preventing-flash-before-hydration pattern). */}
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
      </head>
      {/* suppressHydrationWarning: browser extensions (password managers,
          ad blockers) inject attributes like bis_register into <body> before
          React hydrates. Attribute-only and element-scoped — real hydration
          bugs in children still surface. */}
      <body className="min-h-full" suppressHydrationWarning>
        <Sidebar />
        <main className="ml-56 min-h-screen px-6 py-6 lg:px-8">{children}</main>
        {/* Global keyboard map + Cmd/Ctrl+K palette (ux charter §1.1). */}
        <CommandPalette />
        {/* AI assistant panel, Cmd/Ctrl+J on every route (R-09). */}
        <AssistantPanel />
        {/* Settings-KV → applied-theme reconciliation (R-05). */}
        <ThemeSync />
      </body>
    </html>
  );
}
