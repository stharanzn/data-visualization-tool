import type { NextConfig } from "next";

// The tool is fully client-side, so it builds to plain static files in out/.
// That lets it be hosted on Vercel, Netlify, GitHub Pages or any static bucket.
// NEXT_PUBLIC_BASE_PATH is only needed when serving from a sub-path (e.g. "/lila").
const nextConfig: NextConfig = {
  output: "export",
  basePath: process.env.NEXT_PUBLIC_BASE_PATH || undefined,
  images: { unoptimized: true },
};

export default nextConfig;
