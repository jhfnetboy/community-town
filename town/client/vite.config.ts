// 前端构建配置：root 为 town/client，产物进 town/dist/public。
// maps 和 city 由 scripts/build-maps.mjs 另行放入，所以不能清空整个输出目录。
import { defineConfig, type Plugin } from 'vite';
import { fileURLToPath } from 'node:url';
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';

const here = fileURLToPath(new URL('.', import.meta.url));
const townDir = resolve(here, '..');
const outDir = resolve(townDir, 'dist/public');

/** 只清自己上次产出的 assets/ 目录（带哈希的文件会越积越多），不碰 maps、city。 */
function cleanOwnAssets(): Plugin {
  return {
    name: 'clean-own-assets',
    apply: 'build',
    buildStart() {
      rmSync(resolve(outDir, 'assets'), { recursive: true, force: true });
    },
  };
}

const target = 'http://127.0.0.1:8787'; // wrangler dev 默认端口
const proxy = {
  '/api': { target, changeOrigin: true },
  '/maps': { target, changeOrigin: true },
  '/city': { target, changeOrigin: true },
  '/ws': { target, ws: true, changeOrigin: true },
};

export default defineConfig({
  root: here,
  publicDir: resolve(here, 'public'),
  plugins: [cleanOwnAssets()],
  build: {
    outDir,
    emptyOutDir: false,
    chunkSizeWarningLimit: 2000, // Phaser 本身就有 1MB+
    target: 'es2022',
  },
  server: {
    proxy,
    // shared/ 在 client 之外，要放行
    fs: { allow: [townDir] },
  },
  preview: { proxy },
});
