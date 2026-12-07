import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
      // Serve /agent/* downloads with explicit attachment headers in dev mode
      // and return 404 (never SPA index.html) when a requested binary is absent.
      {
        name: 'serve-agent-downloads',
        configureServer(server) {
          server.middlewares.use('/agent', (req, res, next) => {
            const rawUrl = (req.url || '/').split('?')[0];
            const safeName = path.basename(decodeURIComponent(rawUrl));
            if (!safeName || safeName === '/' || safeName === '.') {
              next();
              return;
            }
            const filePath = path.resolve(__dirname, 'public/agent', safeName);
            if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
              res.statusCode = 404;
              res.setHeader('Content-Type', 'text/plain; charset=utf-8');
              res.end('Not found');
              return;
            }
            const ext = path.extname(safeName).toLowerCase();
            if (ext === '.bat' || ext === '.exe') {
              res.setHeader('Content-Type', 'application/octet-stream');
              res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
            } else if (ext === '.ps1') {
              res.setHeader('Content-Type', 'text/plain; charset=utf-8');
              res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
            }
            if (req.method === 'HEAD') {
              res.setHeader('Content-Length', String(fs.statSync(filePath).size));
              res.statusCode = 200;
              res.end();
              return;
            }
            fs.createReadStream(filePath).pipe(res);
          });
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
