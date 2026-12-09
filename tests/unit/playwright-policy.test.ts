import { describe, expect, it } from "vitest"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { createRequire } from "node:module"

const require = createRequire(import.meta.url)
const packagePath = require.resolve("@playwright/test")
const cli = require.resolve("@playwright/test/cli")
const root = process.cwd()

function policyRun(body: string) {
  const directory = mkdtempSync(path.join(tmpdir(), "corvid-pw-policy-"))
  try {
    writeFileSync(path.join(directory, "policy.config.ts"), `
      import config from ${JSON.stringify(path.join(root, "playwright.config.ts"))};
      export default { ...config, testDir: ${JSON.stringify(directory)}, projects: [{ name: 'policy', testMatch: '**/probe.spec.ts' }],
        webServer: undefined, reporter: 'list', outputDir: ${JSON.stringify(path.join(directory, "out"))}, workers: 1 };
    `)
    writeFileSync(path.join(directory, "probe.spec.ts"), `import { test, expect } from ${JSON.stringify(packagePath)};\n${body}`)
    const result = spawnSync(process.execPath, [cli, "test", "-c", path.join(directory, "policy.config.ts")], {
      cwd: root, env: { ...process.env, CI: "1", FORCE_COLOR: "0" },
      encoding: "utf8", timeout: 30000,
    })
    return { status: result.status, output: `${result.stdout}${result.stderr}`.replace(/\u001b\[[0-9;]*m/g, "") }
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  }
}

describe("Playwright CI policy", () => {
  it("случайный only отклоняется настоящим runner", () => {
    const result = policyRun("test.only('accidental focus', () => { expect(true).toBe(true) });")
    expect(result.output).toMatch(/forbidOnly|\.only/)
    expect(result.status, result.output).toBe(1)
  })

  it("успешный retry не делает flaky-тест зелёным", () => {
    const result = policyRun("test('retry must stay red', ({}, info) => { expect(info.retry).toBeGreaterThan(0) });")
    expect(result.output).toMatch(/1 flaky/)
    expect(result.status, result.output).toBe(1)
  })
})
