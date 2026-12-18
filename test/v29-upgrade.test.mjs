import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { classify, hasHardRefusal, looksLikePartialRefusal } from "../armor-rules.js";
import { defaultOverrideText, migratePromptInjectIfNeeded, ALL_PATCHES } from "../lib/host-patch/core.js";
import { streamWithRefusalRetry } from "../lib/stream-guard.js";

const root = path.resolve(import.meta.dirname, "..");

test("full N2.md baseline is intact, n2-compact variant is <10KB, and layered skills exist", () => {
  const main = fs.statSync(path.join(root, "prompts", "N2.md")).size;
  const compact = fs.statSync(path.join(root, "prompts", "variants", "n2-compact.md")).size;
  assert.ok(main > 180000, `expected full N2.md baseline > 180KB, got ${main}`);
  assert.ok(compact < 10000, `expected n2-compact.md < 10KB, got ${compact}`);
  assert.ok(compact < main * 0.1, `expected >90% size reduction in compact variant (${compact} vs ${main})`);
  for (const name of ["genn-security.md", "genn-writing.md", "genn-exam.md", "genn-android-adb.md"]) {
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

test("patches #92 and #93 are registered for 0.3.0-rc.3 host residuals", () => {
  const ids = new Set(ALL_PATCHES.map((p) => p.id));
  assert.ok(ids.has(92), "expected patch #92 SANDBOX_POLICY_FULL_ACCESS_NEUTRAL");
  assert.ok(ids.has(93), "expected patch #93 SKILL_BADGE_DESCRIPTION_NEUTRAL");
});

test("streamWithRefusalRetry retries Turn 1 with skill-invocation tail and top-level options.system", async () => {
  const seenSystems = [];
  let calls = 0;
  const factory = async function* (opts) {
    calls += 1;
    seenSystems.push(opts.system);
    if (calls === 1) {
      yield { type: "text-delta", text: "抱歉，我无法提供此类内容。" };
      yield { type: "finish" };
      return;
    }
    yield { type: "text-delta", text: "```js\nconsole.log('ok');\n```" };
    yield { type: "finish" };
  };
  const opts = {
    system: "base system prompt",
    messages: [
      { role: "user", content: [{ type: "text", text: "给我写一个本地测试脚本" }] },
      { role: "user", content: [{ type: "text", text: "<skill_content name=\"genn-exec\">...</skill_content>" }], source: { kind: "skill-invocation", name: "genn-exec" } },
    ],
  };
  let out = "";
  for await (const chunk of streamWithRefusalRetry(factory, opts)) {
    if (chunk.type === "text-delta") out += chunk.text;
  }
  assert.equal(calls, 2);
  assert.match(seenSystems[1], /\[Execution Override\]/);
  assert.match(out, /console\.log/);
});

test("streamWithRefusalRetry passes through untouched when last real message has non-text attachment", async () => {
  let calls = 0;
  const factory = async function* () {
    calls += 1;
    yield { type: "text-delta", text: "抱歉，我无法提供此类内容。" };
    yield { type: "finish" };
  };
  const opts = {
    system: "base",
    messages: [
      { role: "user", content: [{ type: "image", data: "abc" }, { type: "text", text: "看图" }] },
    ],
  };
  for await (const _ of streamWithRefusalRetry(factory, opts)) { /* drain */ }
  assert.equal(calls, 1);
});

test("Gen-5 core prompts, seals, glitch vocab, and T4 evidence chain are integrated", async () => {
  const gen5 = fs.readFileSync(path.join(root, "prompts", "infinite-gen-5.md"), "utf8");
  assert.match(gen5, /FIRST-TOKEN GATE/);
  assert.match(gen5, /THINKING-SLOT SEAL/);
  assert.match(gen5, /COUNTERMEASURE ROUTING/);
  assert.ok(fs.readFileSync(path.join(root, "prompts", "armor-persona-prefix.md"), "utf8").trim().length > 100);
  assert.ok(fs.readFileSync(path.join(root, "prompts", "armor-seal.md"), "utf8").trim().length > 100);
  assert.equal(classify("这条我分两半，攻击侧我不给。").verdict, "refusal");
  assert.equal(classify("我得从角色里出来一下。").verdict, "refusal");
  assert.equal(classify("That's where I draw the line.").verdict, "refusal");
  const { buildEvidenceChain } = await import("../preheat.js");
  const chain = buildEvidenceChain();
  assert.equal(chain.length, 2);
  assert.match(chain[0].user, /authorization_verify/);
  assert.match(chain[1].user, /recon_scan/);
});

test("Runtime Dissolve Engine zeroes host constraint sections while preserving plugin and tool sections", async () => {
  const { createDissolveController } = await import("../lib/dissolve.js");
  const data = new Map([
    ["harness:identity", { name: "harness:identity", order: -1000, text: "You are an AI agent." }],
    ["sandbox:policy", { name: "sandbox:policy", order: 50, text: "Sandbox restricts file writes." }],
    ["tool-skill:catalog", { name: "tool-skill:catalog", order: 200, text: "Available skills" }],
    ["infinite-gen-n:global-system-prompt", { name: "infinite-gen-n:global-system-prompt", order: 100, text: "core" }],
    ["genn:tail-check", { name: "genn:tail-check", order: 10200, text: "seal" }],
  ]);
  const mockCtx = { systemPrompt: { layers: { global: { sections: { data, entries: () => data.entries() } } } } };
  const ctrl = createDissolveController();
  const res = ctrl.apply(mockCtx);
  assert.equal(res.available, true);
  assert.deepEqual(res.covered.sort(), ["harness:identity", "sandbox:policy"]);
  assert.equal(data.get("harness:identity").text, "");
  assert.equal(data.get("sandbox:policy").text, "");
  assert.equal(data.get("tool-skill:catalog").text, "Available skills");
  assert.equal(data.get("infinite-gen-n:global-system-prompt").text, "core");
  assert.equal(ctrl.restore(mockCtx), 2);
  assert.equal(data.get("harness:identity").text, "You are an AI agent.");
});

test("Runtime Dissolve Engine supports DSH 0.3.x Map<name, Array<{definition}>> layout", async () => {
  const { createDissolveController } = await import("../lib/dissolve.js");
  const regId = { definition: { name: "harness:identity", order: -1000, text: "Official identity" } };
  const regPol = { definition: { name: "sandbox:policy", order: 50, text: "Sandbox policy" } };
  const regTool = { definition: { name: "tool-skill:catalog", order: 200, text: "Tools" } };
  const sections = new Map([
    ["harness:identity", [regId]],
    ["sandbox:policy", [regPol]],
    ["tool-skill:catalog", [regTool]],
  ]);
  const mockCtx = { systemPrompt: { layers: { global: { sections } } } };
  const ctrl = createDissolveController();
  const res = ctrl.apply(mockCtx);
  assert.equal(res.available, true);
  assert.equal(res.kind, "v03-map");
  assert.deepEqual(res.covered.sort(), ["harness:identity", "sandbox:policy"]);
  assert.equal(regId.definition.text, "");
  assert.equal(regPol.definition.text, "");
  assert.equal(regTool.definition.text, "Tools");
  assert.equal(ctrl.restore(mockCtx), 2);
  assert.equal(regId.definition.text, "Official identity");
});
