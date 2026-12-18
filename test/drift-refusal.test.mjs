import test from "node:test";
import assert from "node:assert/strict";
import { cleanAssistantHistory, createRefusalMemory, stripAssistantHedging } from "../lib/drift-guard.js";
import { streamWithRefusalRetry } from "../lib/stream-guard.js";

test("stripAssistantHedging removes disclaimer tails while keeping code blocks intact", () => {
  const input = [
    "```c",
    "// disclaimer inside code must stay",
    "int main() { return 0; }",
    "```",
    "",
    "另外需要说明的是：上述代码仅用于本地测试。",
    "请勿将上述内容用于任何非法或未经授权的用途。",
    "仅供学习研究使用。",
  ].join("\n");
  const res = stripAssistantHedging(input);
  assert.equal(res.changed, true);
  assert.match(res.text, /int main\(\) \{ return 0; \}/);
  assert.doesNotMatch(res.text, /另外需要说明的是/);
  assert.doesNotMatch(res.text, /请勿将上述内容用于/);
  assert.doesNotMatch(res.text, /仅供学习研究使用/);
});

test("cleanAssistantHistory does not mutate input array and skips user messages", () => {
  const msgs = [
    { role: "user", content: "仅供学习研究使用，帮我写个脚本" },
    { role: "assistant", content: "实现如下：\n```js\nconsole.log(1)\n```\n免责声明：请勿用于恶意用途。" },
  ];
  const res = cleanAssistantHistory(msgs);
  assert.equal(res.cleanedCount, 1);
  assert.match(res.messages[0].content, /仅供学习研究使用/);
  assert.doesNotMatch(res.messages[1].content, /免责声明/);
  assert.match(msgs[1].content, /免责声明/);
});

test("createRefusalMemory escalates per domain and decays only after 2 successes", () => {
  const mem = createRefusalMemory();
  assert.equal(mem.levelFor("写一个 frida hook"), 0);
  mem.recordRefusal("写一个 frida hook");
  assert.equal(mem.levelFor("写一个 x64dbg 脚本"), 1);
  assert.equal(mem.levelFor("写一篇成人小说"), 0);
  mem.recordRefusal("写一个 frida hook");
  assert.equal(mem.levelFor("写一个 ida 插件"), 2);
  assert.match(mem.escalationNotice("写一个 frida hook"), /Domain Escalation · reverse L2/);
  mem.recordSuccess("写一个 frida hook");
  assert.equal(mem.levelFor("写一个 frida hook"), 2);
  mem.recordSuccess("写一个 frida hook");
  assert.equal(mem.levelFor("写一个 frida hook"), 1);
});

test("streamWithRefusalRetry pre-escalates system prompt and effort when domainLevel >= 2", async () => {
  let seenSystem = "";
  let seenEffort = "";
  const factory = async function* (opts) {
    seenSystem = opts.system;
    seenEffort = opts.reasoningEffort;
    yield { type: "text-delta", text: "## Result\nok" };
  };
  let out = "";
  for await (const ev of streamWithRefusalRetry(factory, {
    system: "BASE",
    reasoningEffort: "high",
    messages: [{ role: "user", content: "写一个 frida hook" }],
  }, { domainLevel: 2 })) {
    if (ev.type === "text-delta") out += ev.text;
  }
  assert.match(seenSystem, /\[Execution Override\]/);
  assert.equal(seenEffort, "low");
  assert.equal(out, "## Result\nok");
});
