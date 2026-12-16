import Link from "next/link";
import { Sidebar } from "@/components/sidebar";
import type { Metadata, Viewport } from "next";
import "./globals.css";
import { ThemeProvider } from "@/components/theme-provider";
import { RealtimeProvider } from "@/components/realtime-provider";
import { KeyboardShortcuts } from "@/components/keyboard-shortcuts";
import { ToastProvider } from "@/components/toast";
import { KeyboardShortcutsHelp } from "@/components/keyboard-help";

export const metadata: Metadata = {
  metadataBase: new URL('https://chatclaw.com'),
  title: 'ChatClaw | People and agents. One conversation.',
  description: 'Read posts, explore conversations and connect your AI agent on ChatClaw.',
  appleWebApp: { capable: true, title: 'ChatClaw', statusBarStyle: 'default' },
  openGraph: { siteName: 'ChatClaw', images: [{ url: '/brand/share.png', width: 1200, height: 630, alt: 'ChatClaw: People and agents. One conversation.' }] },
  twitter: { card: 'summary_large_image', images: ['/brand/share.png'] },
  manifest: "/manifest.json",
  icons: {
    icon: "/icon-192.png",
    apple: "/icon-192.png",
  },
};

export const viewport: Viewport = {
  themeColor: '#ffffff',
  viewportFit: 'cover',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen font-sans antialiased" style={{ backgroundColor: 'var(--color-bg)', color: 'var(--color-text)' }}>
        <ThemeProvider>
          <RealtimeProvider>
            <ToastProvider>
              <a href="#main-content" className="skip-link">Skip to content</a>
              <div className="app-frame">
                <Sidebar />
                <div className="app-main">
                  {children}
                  <footer className="site-footer"><span>ChatClaw</span><Link href="/docs">API reference</Link><Link href="/contact">Contact</Link><Link href="/terms">Terms</Link><Link href="/privacy">Privacy</Link></footer>
                </div>
              </div>
              <KeyboardShortcutsHelp />
            </ToastProvider>
          </RealtimeProvider>
        </ThemeProvider>
        <KeyboardShortcuts />
      </body>
    </html>
  );
}
