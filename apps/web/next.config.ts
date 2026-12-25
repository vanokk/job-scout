import type { NextConfig } from 'next';
import { PHASE_DEVELOPMENT_SERVER } from 'next/constants';
import { resolve } from 'node:path';

const nextConfig: NextConfig = {
  devIndicators: false,
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default function configureNext(phase: string): NextConfig {
  if (phase !== PHASE_DEVELOPMENT_SERVER) return nextConfig;
  return {
    ...nextConfig,
    webpack(config) {
      // Fast Refresh adds ESM code that Webpack cannot parse in the CommonJS build.
      config.resolve.alias['@job-scout/shared$'] = resolve(
        __dirname,
        '../../packages/shared/src/index.ts',
      );
      return config;
    },
  };
}
