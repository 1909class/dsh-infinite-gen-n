import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

// 回归：restart-desktop.js 由 Electron 以 ELECTRON_RUN_AS_NODE=1 拉起，其 fs 带 asar 支持：
// 只要 resources/app.asar 还在，statSync(app.asar).isFile() 返回 false（被伪装成目录），
// 旧逻辑据此直接 return true，既不改名也不打日志 → macOS「一键破甲」重启后仍停在密封态。
// 修复改用 original-fs（真实磁盘 fs）。这里直接用真实 Electron 二进制验证。
const root = path.resolve(import.meta.dirname, "..");
const helper = path.join(root, "lib", "host-patch", "restart-desktop.js");
const candidates = [
  process.env.DSH_ELECTRON_BIN,
  "/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness",
].filter(Boolean);
const electron = candidates.find((p) => fs.existsSync(p));

// 最小可解析 asar：Chromium pickle 头 [a=4][headerPickleSize][payloadSize][jsonLen] + JSON + pad。
// 头部按 8 字节对齐填充（与 Electron asar 读取器一致），空索引 {"files":{}}。
function buildMinimalAsar() {
  const json = Buffer.from('{"files":{}}', "utf8");
  const pad = (8 - (json.length % 8)) % 8;
  const payloadSize = json.length + pad;
  const head = Buffer.alloc(16);
  head.writeUInt32LE(4, 0);
  head.writeUInt32LE(payloadSize + 4, 4);
  head.writeUInt32LE(payloadSize, 8);
  head.writeUInt32LE(json.length, 12);
  return Buffer.concat([head, json, Buffer.alloc(pad)]);
}

test("restart helper renames sealed app.asar aside under Electron's asar-patching fs", { skip: !electron && "需真实 Electron 二进制（设置 DSH_ELECTRON_BIN）" }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "genn-asar-swap-"));
  try {
    const asar = path.join(tmp, "Resources", "app.asar");
    fs.mkdirSync(path.dirname(asar), { recursive: true });
    fs.writeFileSync(asar, buildMinimalAsar());

    // 前提：真实 Electron fs 确实把 asar 当目录（即旧代码命中的分支）。
    const probe = spawnSync(electron, ["-e", "const fs=require('fs');process.stdout.write(String(fs.statSync(process.argv[1]).isFile()))", asar], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      encoding: "utf8",
    });
    assert.equal(probe.stdout, "false", "前提：Electron fs 应把 app.asar 报告为非文件; stderr=" + probe.stderr.slice(0, 200));

    // 不杀进程、不重启，只验证 helper 把 asar 挪走。
    const payload = { kind: "desktop", execPath: electron, argv: [], cwd: tmp, pid: 0, respawn: false, killApp: false, asar };
    const r = spawnSync(electron, [helper], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", GENN_RESTART: JSON.stringify(payload) },
      encoding: "utf8",
    });
    assert.equal(r.status, 0, "status=" + r.status + " stderr=" + r.stderr.slice(0, 300));
    assert.equal(fs.existsSync(asar), false, "app.asar 应被改名挪走");
    assert.equal(fs.existsSync(`${asar}.bak`), true, "app.asar.bak 应存在");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
