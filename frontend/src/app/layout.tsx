import type { Metadata } from "next";
import "./globals.css";

// Every page is rendered per request so Next.js can attach the CSP nonce from middleware.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "DocChat — answers from your documents",
  description: "Upload your documents and ask questions. Every answer is cited.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen">{children}</body>
    </html>
  );
}
