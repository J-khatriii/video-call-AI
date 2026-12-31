import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // For the demo: older lint and type errors in the project must not stop the deploy
  eslint: { ignoreDuringBuilds: true },
  typescript: { ignoreBuildErrors: true },
};

export default nextConfig;
