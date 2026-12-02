import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  experimental: {
    // Image uploads to the asset library (20 MB per file, plus form overhead).
    serverActions: { bodySizeLimit: "21mb" },
  },
  transpilePackages: [
    "@imagineer/shared",
    "@imagineer/providers",
    "@imagineer/video-core",
    "@imagineer/video-react",
    "@imagineer/voice",
    "@imagineer/director",
    "@imagineer/code-mode",
    "@imagineer/images",
    "@imagineer/analyzer",
    "@imagineer/skills",
  ],
  async headers() {
    return [
      // Everything except the script sandbox may never be framed.
      { source: "/((?!sandbox/).*)", headers: securityHeaders },
      {
        // The sandbox runner sets its own CSP (frame-ancestors 'self') in the route.
        source: "/sandbox/:path*",
        headers: [
          ...securityHeaders.filter((h) => h.key !== "X-Frame-Options"),
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
        ],
      },
    ];
  },
};

export default nextConfig;
