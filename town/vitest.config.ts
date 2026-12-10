import { defineConfig } from 'vitest/config';

// 只跑 node 环境的纯逻辑单测（不依赖 Workers 运行时）
export default defineConfig({
  test: {
    environment: 'node',
    include: ['worker/test/**/*.test.ts', 'shared/**/*.test.ts', 'client/src/**/*.test.ts'],
  },
});
