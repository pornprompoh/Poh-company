import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PRODUCTION_SITE_URL = 'https://poh-company.vercel.app';

function resolvePublicSiteUrl(): string {
  const explicit = process.env.VITE_SITE_URL?.trim();
  if (explicit !== undefined && explicit.length > 0) {
    return explicit.replace(/\/+$/, '');
  }
  const vercelProd = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (vercelProd !== undefined && vercelProd.length > 0) {
    const normalized = vercelProd.startsWith('http') ? vercelProd : `https://${vercelProd}`;
    return normalized.replace(/\/+$/, '');
  }
  const vercelPreview = process.env.VERCEL_URL?.trim();
  if (vercelPreview !== undefined && vercelPreview.length > 0) {
    const normalized = vercelPreview.startsWith('http') ? vercelPreview : `https://${vercelPreview}`;
    return normalized.replace(/\/+$/, '');
  }
  return DEFAULT_PRODUCTION_SITE_URL;
}

function injectShareMetaSiteUrlPlugin(): Plugin {
  const siteUrl = resolvePublicSiteUrl();
  return {
    name: 'poh-company-site-url-meta',
    transformIndexHtml(html: string): string {
      return html.replaceAll('__SITE_URL__', siteUrl);
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), injectShareMetaSiteUrlPlugin()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    port: 5173,
  },
});
