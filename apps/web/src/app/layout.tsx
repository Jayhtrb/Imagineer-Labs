import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "@fontsource/manrope/400.css";
import "@fontsource/manrope/500.css";
import "@fontsource/manrope/600.css";
import "@fontsource/manrope/700.css";
import "@fontsource/manrope/800.css";
import "@fontsource/fraunces/500.css";
import "@fontsource/fraunces/600.css";
import "@fontsource/fraunces/400-italic.css";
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
  themeColor: "#08120f",
  colorScheme: "dark",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-dvh bg-background text-foreground">{children}</body>
    </html>
  );
}
