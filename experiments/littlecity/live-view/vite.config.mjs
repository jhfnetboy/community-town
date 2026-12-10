// 3D 实时视图适配层的库构建配置：入口 townview.ts，别名 @ → Little City 的 src，打成一个 ES 模块。
// 由 build-live.sh 在 Little City 克隆目录里调用（vite 和 three 都从那里解析）。
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const LC = process.env.LC ?? path.resolve(here, '../../../../littlecity.io');

export default {
  root: LC,
  // 不带 public 目录，不拷贝 Little City 的静态资源
  publicDir: false,
  resolve: { alias: { '@': path.join(LC, 'src') } },
  // 统计上报的 key 一律关掉
  define: { 'import.meta.env.VITE_POSTHOG_KEY': '""', 'import.meta.env.VITE_FORUM_URL': '""' },
  build: {
    target: 'es2022',
    outDir: process.env.OUT ?? path.resolve(here, '../../../web/live'),
    emptyOutDir: true,
    minify: true,
    lib: { entry: path.join(here, 'townview.ts'), formats: ['es'], fileName: () => 'townview.js' },
    rollupOptions: { output: { codeSplitting: false } },
  },
};
