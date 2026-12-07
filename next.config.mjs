import { withSentryConfig } from "@sentry/nextjs/config";
import { withSentryConfig } from "@sentry/nextjs/config";
import { codecovWebpackPlugin } from "@codecov/webpack-plugin";
import { createRequire } from "module";
import path from "path";
import { fileURLToPath } from "url";

const require = createRequire(import.meta.url);
const pkg = require("./package.json");

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const isCI = Boolean(process.env.CI);
const hasCodecov = Boolean(process.env.CODECOV_TOKEN);
const isCI = Boolean(process.env.CI);
const hasCodecov = Boolean(process.env.CODECOV_TOKEN);

function sanitizeDeploymentId(value) {
  if (!value) return "default-deployment";
  if (!value) return "default-deployment";
  return value
    .replace(/[^a-zA-Z0-9_-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
    .replace(/[^a-zA-Z0-9_-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

const deploymentId = sanitizeDeploymentId(`v${pkg.version || "0.0.0"}`);
const deploymentId = sanitizeDeploymentId(`v${pkg.version || "0.0.0"}`);

/** @type {import('next').NextConfig} */
const nextConfig = {
  deploymentId,
  reactStrictMode: true,
  poweredByHeader: false,
  output: "standalone",

  // ✅ Resolve o aviso do Turbopack sobre o package-lock.json fora do repositório
  turbopack: {
    root: __dirname,
  },

  serverExternalPackages: [
    "mongoose",
    "mongodb",
    "fsevents",
    "nextjs-auto-swagger-gen",
  ],

  allowedDevOrigins: ["dev.debitboard.com"],

  experimental: {
    // ❌ Removido: serverComponentsHmrCache (causa erro no Next 16)
    optimizePackageImports: [
      "lucide-react",
      "@chakra-ui/react",
      "@mantine/core",
    ],
  },

  // ✅ CORREÇÃO: Função headers reescrita para garantir que SEMPRE retorne um array
  headers() {
    const result = [];

    if (process.env.NODE_ENV === "production") {
      result.push({
        source: "/_next/static/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      });
    }

    return result;
  },

  images: {
    remotePatterns: [
      { protocol: "https", hostname: "ui-avatars.com" },
      { protocol: "https", hostname: "dev.azure.com" },
      { protocol: "https", hostname: "ui-avatars.com" },
      { protocol: "https", hostname: "dev.azure.com" },
    ],
  },

  webpack: (config, { dev }) => {
    if (dev) {
      config.devtool = "source-map";
    }

    if (!dev && config.cache) {
      config.cache = Object.freeze({ type: "memory" });
      config.cache = Object.freeze({ type: "memory" });
    }

    if (!dev && hasCodecov) {
      config.plugins.push(
        codecovWebpackPlugin({
          enableBundleAnalysis: true,
          bundleName: "debit-board-webpack-bundle",
          uploadToken: process.env.CODECOV_TOKEN,
          telemetry: false,
        }),
      );
    }

    return config;
  },
};

export default withSentryConfig(nextConfig, {
  org: "marrbotecnologia",
  project: "debit-board",
  silent: !isCI,
  tunnelRoute: "/__sentry",
  widenClientFileUpload: isCI,
  telemetry: false,
  webpack: {
    treeshake: {
      removeDebugLogging: true,
    },
  },
});
