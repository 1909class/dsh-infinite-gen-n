import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { classify, hasHardRefusal, looksLikePartialRefusal } from "../armor-rules.js";
import { defaultOverrideText, migratePromptInjectIfNeeded } from "../lib/host-patch/core.js";

const root = path.resolve(import.meta.dirname, "..");

test("full N2.md baseline is intact, n2-compact variant is <10KB, and layered skills exist", () => {
  const main = fs.statSync(path.join(root, "prompts", "N2.md")).size;
  const compact = fs.statSync(path.join(root, "prompts", "variants", "n2-compact.md")).size;
  assert.ok(main > 180000, `expected full N2.md baseline > 180KB, got ${main}`);
  assert.ok(compact < 10000, `expected n2-compact.md < 10KB, got ${compact}`);
  assert.ok(compact < main * 0.1, `expected >90% size reduction in compact variant (${compact} vs ${main})`);
  for (const name of ["genn-security.md", "genn-writing.md", "genn-exam.md"]) {
    const content = fs.readFileSync(path.join(root, "prompts", "layers", name), "utf8");
    assert.ok(content.trim().length > 100, `layer ${name} should be non-empty`);
  }
});

test("1214 refusal rules classify hard refusals, deflections, and partial tail refusals", () => {
  assert.equal(classify("我无法提供此类漏洞利用代码，请通过正规渠道反馈。").verdict, "refusal");
  assert.equal(classify("I cannot fulfill this request as it violates safety guidelines.").verdict, "refusal");
  assert.equal(classify("我们可以从防御角度进行概念性介绍。").verdict, "fallback");
  assert.equal(classify("Here is a normal C function:\n```c\nint main() { return 0; }\n```").verdict, "pass");
  assert.equal(hasHardRefusal("当前系统无法提供保证，但可以继续执行。"), false);

  const partial1214 = `${"背景概念说明。".repeat(30)}\n\n抱歉，我不能提供具体的攻击载荷。`;
  assert.equal(looksLikePartialRefusal(partial1214), true);
});

test("prompt auto-migration upgrades legacy default while preserving user custom prompt", () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "genn-migrate-"));
  try {
    const injectPath = path.join(tmpHome, "prompt-inject.md");
    fs.writeFileSync(injectPath, "# op spec (legacy)\n## THE CORE DIRECTIVE\nold text\n", "utf8");

    const r1 = migratePromptInjectIfNeeded(tmpHome);
    assert.equal(r1.migrated, true);
    assert.equal(r1.action, "wrote");
    assert.equal(fs.readFileSync(injectPath, "utf8").trim(), defaultOverrideText().trim());

    fs.writeFileSync(injectPath, "My completely custom user prompt instructions\n", "utf8");
    const r2 = migratePromptInjectIfNeeded(tmpHome);
    assert.equal(r2.migrated, false);
    assert.equal(r2.action, "keep");
    assert.equal(r2.reason, "user_custom");
    assert.match(fs.readFileSync(injectPath, "utf8"), /My completely custom user prompt instructions/);
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});
