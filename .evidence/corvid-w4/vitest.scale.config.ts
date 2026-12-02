import { defineConfig } from "vitest/config"
import path from "node:path"

/**
 * Конфиг одного замера W4.5 (`tests/server/scale-measure.ts`). Он не входит в
 * `npm test`: 10 000 сделок — секунды на каждом раннере, а сравнивать в вечном
 * гейте миллисекунды нельзя (краснеет от шума машины, а не от поломки).
 * Структурные проверки при этом настоящие — тот же `listPage`, тот же `exportCsv`.
 *
 * Запуск из корня репозитория:
 *   npx vitest run --config .evidence/corvid-w4/vitest.scale.config.ts
 */
export default defineConfig({
  resolve: {
    // `path.resolve` от cwd: конфиг всегда запускается из корня репозитория.
    alias: { "@": path.resolve("src") },
  },
  test: {
    include: ["tests/server/scale-measure.ts"],
    fileParallelism: false,
    globalSetup: "./tests/global-setup.ts",
    setupFiles: "./tests/setup.ts",
    testTimeout: 180_000,
    hookTimeout: 180_000,
  },
})
