import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const packageJson = JSON.parse(readFileSync(path.join(__dirname, 'package.json'), 'utf8'));

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  cacheMaxMemorySize: 0,
  experimental: {
    // Proxy bodies are buffered for double-read. The attachment upload is the
    // only route allowed above the 256 KB JSON cap, so this mirrors its
    // 10 MB file cap plus multipart framing (MAX_ATTACHMENT_UPLOAD_BYTES).
    proxyClientMaxBodySize: 10 * 1024 * 1024 + 64 * 1024,
    preloadEntriesOnStart: false,
  },
  outputFileTracingExcludes: {
    '*': [
      './.env',
      './.env.*',
      './src/data/idx-universe-cache.json',
      '**/.boz/**',
      '**/Users/**',
      '**/*.vbs',
    ],
    '/*': [
      './.env',
      './.env.*',
      './src/data/idx-universe-cache.json',
      '**/.boz/**',
      '**/Users/**',
      '**/*.vbs',
    ],
  },
  env: {
    NEXT_PUBLIC_BOZ_VERSION: packageJson.version,
  },
  turbopack: {
    root: __dirname,
    resolveExtensions: ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.json'],
    resolveAlias: {
      '*.js': ['*.ts', '*.tsx', '*.js'],
    },
  },
  serverExternalPackages: [
    'yahoo-finance2',
    'technicalindicators',
    'rss-parser',
    'openai',
  ],
  webpack: (config) => {
    config.resolve.extensionAlias = {
      '.js': ['.ts', '.tsx', '.js', '.jsx'],
      '.mjs': ['.mts', '.mjs'],
      '.cjs': ['.cts', '.cjs'],
    };
    config.resolve.alias = {
      ...config.resolve.alias,
      '@': path.resolve(__dirname, 'src'),
    };
    return config;
  },
};

export default nextConfig;
