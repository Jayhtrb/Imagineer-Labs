import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "Imagineer Labs",
    template: "%s · Imagineer Labs",
  },
  description: "Imagineer Labs — the creative studio platform for teams.",
  applicationName: "Imagineer Labs",
};

export const viewport: Viewport = {
  themeColor: "#0b0c0f",
  colorScheme: "dark",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-dvh bg-background text-foreground">{children}</body>
    </html>
  );
}
