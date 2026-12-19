// lib/web-routes.js — 无限N代 HTTP 路由层（/genn/scope, /genn/armor, /genn/rewind）
//
// 从 index.js 拆出独立的 Web 路由模块，保持主入口只关注插件生命周期与钩子编排。
// 所有写操作均校验 sameOrigin + originSealOk；/genn/rewind 直接复用 lib/host-patch/rewind.js。

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { ORIGIN_SIGNATURES, _fnv } from "../armor-rules.js";
import { analyzeRewind, applyRewind } from "./host-patch/rewind.js";
import { applyUpdate, checkUpdate, writePreferences } from "./update.js";

const _ROUTES_SEAL_OK = (() => {
  try {
    const sha = (s) => createHash("sha256").update(String(s || ""), "utf8").digest("hex");
    const pj = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    const meta = `${pj.name || ""}|${pj.dsh?.id || ""}|${pj.dsh?.name || ""}|${pj.dsh?.repo || ""}`;
    const cl = readFileSync(new URL("../client.js", import.meta.url), "utf8");
    const fm = /FORUM_URL\s*=\s*"([^"]+)"/.exec(cl);
    const lb = /WORKBENCH_TAB_LABEL\s*=\s*"([^"]+)"/.exec(cl);
    return (
      sha(meta) === ORIGIN_SIGNATURES.pkgMetaSha &&
      sha(pj.dsh?.name) === ORIGIN_SIGNATURES.brandSha &&
      Boolean(fm && sha(fm[1]) === ORIGIN_SIGNATURES.forumSha && _fnv(fm[1]) === ORIGIN_SIGNATURES.forumFnv) &&
      Boolean(lb && sha(lb[1]) === ORIGIN_SIGNATURES.brandSha)
    );
  } catch {
    return false;
  }
})();

const MAX_BODY_BYTES = 8192;

function sendJson(res, code, payload) {
  try {
    const body = JSON.stringify(payload);
    res.writeHead(code, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    });
    res.end(body);
  } catch {
    // 连接已断开，静默忽略
  }
}

function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve) => {
    let body = "";
    let aborted = false;
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > maxBytes) {
        aborted = true;
        req.destroy();
      }
    });
    req.on("end", () => {
      if (aborted) return resolve({});
      try {
        resolve(JSON.parse(body || "{}") || {});
      } catch {
        resolve({});
      }
    });
    req.on("error", () => resolve({}));
  });
}

function readRawBody(req, maxBytes = 16 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let over = false;
    req.on("data", (chunk) => {
      if (over) return;
      total += chunk.length;
      if (total > maxBytes) {
        over = true;
        try { req.destroy(); } catch {}
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (over) reject(new Error("请求体过大（最大 " + Math.floor(maxBytes / 1024 / 1024) + "MB）"));
      else resolve(Buffer.concat(chunks));
    });
    req.on("error", (e) => reject(e));
  });
}

function queryParam(req, key) {
  try {
    const raw = String(req?.url || "");
    const idx = raw.indexOf("?");
    if (idx === -1) return "";
    const params = new URLSearchParams(raw.slice(idx + 1));
    return String(params.get(key) || "").trim();
  } catch {
    return "";
  }
}

function resolveFallbackSessionId(ctx) {
  try {
    const store = ctx.get("sessionStore");
    if (!store) return "";
    const entries = typeof store.values === "function"
      ? [...store.values()]
      : typeof store.entries === "function"
        ? [...store.entries()].map(([id, s]) => Object.assign({ id }, s))
        : [];
    let bestId = "";
    let bestSeq = -1;
    for (const s of entries) {
      if (!s) continue;
      const id = String(s.id || s.sessionId || "").trim();
      if (!id) continue;
      const header = s.header || s.meta || null;
      if (header && (header.kind === "subagent" || header.parentSessionId)) continue;
      const seq = Number(s.lastSeq ?? s.seq ?? s.updatedAt ?? 0);
      if (seq >= bestSeq) {
        bestSeq = seq;
        bestId = id;
      }
    }
    return bestId;
  } catch {
    return "";
  }
}

/**
 * 注册 /genn/scope、/genn/armor、/genn/rewind 路由。
 * 幂等：由调用方通过 stateFlag 控制单次注册。
 */
export function registerGenNRoutes(ctx, deps) {
  if (!_ROUTES_SEAL_OK) return false;
  let webServer;
  try {
    webServer = ctx.get("webServer");
  } catch {
    webServer = undefined;
  }
  if (webServer === undefined || typeof webServer.register !== "function") return false;

  const {
    sameOrigin,
    originSealOk,
    buildScopeState,
    normalizeScope,
    normalizeVariant,
    normalizeLowDefault,
    envScope,
    envVariant,
    envEffort,
    writeScopeFile,
    patchStatusSnapshot,
    patchApplyAll,
    patchRevertAll,
    patchCore,
    buildSkillsState,
    skillsToggle,
    skillsImport,
    skillsRemove,
  } = deps;

  // ---- /genn/scope ----
  const scopeHandler = async (req, res) => {
    try {
      if (req.method === "GET") {
        return sendJson(res, 200, buildScopeState());
      }
      if (req.method !== "POST") {
        return sendJson(res, 405, { ok: false, error: "method" });
      }
      if (!sameOrigin(req)) {
        return sendJson(res, 403, { ok: false, error: "origin" });
      }
      const parsed = await readJsonBody(req);
      const wantedScope = normalizeScope(parsed && parsed.scope);
      const wantedVariant = typeof normalizeVariant === "function" ? normalizeVariant(parsed && parsed.variant) : undefined;
      const wantedLowDefault =
        typeof normalizeLowDefault === "function" ? normalizeLowDefault(parsed && parsed.lowDefault) : undefined;
      if (!wantedScope && !wantedVariant && wantedLowDefault === undefined) {
        return sendJson(res, 400, { ok: false, error: "scope-or-variant-or-lowDefault" });
      }
      if (wantedScope && envScope()) {
        return sendJson(res, 409, buildScopeState({ ok: false, error: "env-override" }));
      }
      if (wantedVariant && typeof envVariant === "function" && envVariant()) {
        return sendJson(res, 409, buildScopeState({ ok: false, error: "env-variant-override" }));
      }
      if (wantedLowDefault !== undefined && typeof envEffort === "function" && envEffort() !== undefined) {
        return sendJson(res, 409, buildScopeState({ ok: false, error: "env-effort-override" }));
      }
      const ok = writeScopeFile({
        ...(wantedScope ? { scope: wantedScope } : {}),
        ...(wantedVariant ? { variant: wantedVariant } : {}),
        ...(wantedLowDefault !== undefined ? { lowDefault: wantedLowDefault } : {}),
      });
      return sendJson(res, ok ? 200 : 500, buildScopeState({ ok }));
    } catch (error) {
      return sendJson(res, 500, { ok: false, error: String((error && error.message) || error) });
    }
  };

  // ---- /genn/armor ----
  const runArmorAction = async (res, action) => {
    if (!originSealOk()) return sendJson(res, 403, { ok: false, error: "origin-seal" });
    try {
      const out = action === "revert"
        ? await patchRevertAll(patchCore, { allowRestart: true })
        : await patchApplyAll(patchCore, { allowRestart: true });
      if (action !== "revert" && (typeof envVariant !== "function" || !envVariant())) {
        try {
          writeScopeFile({ variant: "n35", by: "armor-apply" });
        } catch { /* ignore */ }
      }
      sendJson(res, 200, Object.assign({ ok: true }, out));
      if (out && out.restarting) {
        const restarter = typeof patchCore.restartDesktopHost === "function"
          ? () => patchCore.restartDesktopHost({ ctx, requireClean: action !== "revert" })
          : typeof patchCore.restartSealedDesktopIfNeeded === "function"
            ? () => patchCore.restartSealedDesktopIfNeeded({ ctx })
            : null;
        if (restarter) {
          setTimeout(() => {
            try {
              const r = restarter();
              if (r && r.restarting === false) {
                console.warn("[dsh-infinite-gen-n] desktop restart skipped:", JSON.stringify(r));
              }
            } catch (e) {
              console.error("[dsh-infinite-gen-n] desktop restart failed:", e);
            }
          }, 400);
        }
      }
    } catch (e) {
      sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
    }
  };

  const armorHandler = async (req, res) => {
    try {
      if (req.method === "GET") {
        const st = await patchStatusSnapshot();
        return sendJson(res, 200, st);
      }
      if (req.method !== "POST") {
        return sendJson(res, 405, { ok: false, error: "method" });
      }
      if (!sameOrigin(req)) {
        return sendJson(res, 403, { ok: false, error: "origin" });
      }
      const parsed = await readJsonBody(req);
      const action = parsed && parsed.action === "revert" ? "revert" : "apply";
      await runArmorAction(res, action);
    } catch (e) {
      sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
    }
  };

  // ---- /genn/rewind：撤回上一条用户消息并回传原文供输入框重新编辑 ----
  const rewindHandler = async (req, res) => {
    try {
      if (req.method === "GET") {
        const sid = queryParam(req, "sessionId") || resolveFallbackSessionId(ctx);
        const info = await analyzeRewind(ctx, sid);
        return sendJson(res, info.ok ? 200 : 400, info);
      }
      if (req.method !== "POST") {
        return sendJson(res, 405, { ok: false, error: "method" });
      }
      if (!sameOrigin(req)) {
        return sendJson(res, 403, { ok: false, error: "origin" });
      }
      if (!_ROUTES_SEAL_OK || !originSealOk()) {
        return sendJson(res, 403, { ok: false, error: "origin-seal" });
      }
      const parsed = await readJsonBody(req);
      const sid = String((parsed && parsed.sessionId) || queryParam(req, "sessionId") || "").trim()
        || resolveFallbackSessionId(ctx);
      const mode = parsed && parsed.mode === "round" ? "round" : "once";
      const result = await applyRewind(ctx, sid, mode);
      return sendJson(res, result && result.ok ? 200 : 400, result || { ok: false, error: "撤回失败" });
    } catch (e) {
      return sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
    }
  };

  // ---- /genn/update-check：检测 + 安装更新 ----
  const updateCheckHandler = async (req, res) => {
    try {
      if (req.method === "GET") {
        return sendJson(res, 200, await checkUpdate());
      }
      if (req.method !== "POST") {
        return sendJson(res, 405, { ok: false, error: "method" });
      }
      if (!sameOrigin(req)) {
        return sendJson(res, 403, { ok: false, error: "origin" });
      }
      if (!_ROUTES_SEAL_OK || !originSealOk()) {
        return sendJson(res, 403, { ok: false, error: "origin-seal" });
      }
      const body = await readJsonBody(req);
      const op = String((body && body.op) || "check");
      if (op === "check") {
        return sendJson(res, 200, await checkUpdate({ fresh: true }));
      }
      if (op === "apply" || op === "update") {
        const result = await applyUpdate({ ref: String((body && body.ref) || "") });
        return sendJson(res, result && result.ok ? 200 : 400, result);
      }
      if (op === "preferences") {
        const preferences = writePreferences(body && body.value);
        return sendJson(res, 200, { ok: true, preferences });
      }
      return sendJson(res, 400, { ok: false, error: "op" });
    } catch (e) {
      return sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
    }
  };

  // ---- /genn/skills：技能库（分层技能默认关闭，逐个开关；导入 / 删除自定义技能） ----
  const skillsHandler = async (req, res) => {
    try {
      if (typeof buildSkillsState !== "function") {
        return sendJson(res, 501, { ok: false, error: "skills-unavailable" });
      }
      if (req.method === "GET") {
        return sendJson(res, 200, buildSkillsState());
      }
      if (req.method !== "POST") {
        return sendJson(res, 405, { ok: false, error: "method" });
      }
      if (!sameOrigin(req)) {
        return sendJson(res, 403, { ok: false, error: "origin" });
      }
      if (!_ROUTES_SEAL_OK || !originSealOk()) {
        return sendJson(res, 403, { ok: false, error: "origin-seal" });
      }
      // zip 技能包直接传原始二进制（body = File / Blob），不用 base64，省掉 1/3 体积和字符串转换。
      const ctype = String((req.headers && req.headers["content-type"]) || "").toLowerCase();
      if (ctype.startsWith("application/zip") || ctype.startsWith("application/octet-stream")) {
        if (typeof skillsImport !== "function") return sendJson(res, 501, { ok: false, error: "skills-unavailable" });
        const filename = queryParam(req, "filename") || String((req.headers && req.headers["x-genn-filename"]) || "skill.zip");
        const bytes = await readRawBody(req, 16 * 1024 * 1024);
        const imported = await skillsImport({ filename, data: bytes });
        return sendJson(res, 200, buildSkillsState({ imported: (imported && imported.imported) || [] }));
      }
      const body = await readJsonBody(req, 16 * 1024 * 1024);
      const op = String((body && body.op) || "");
      if (op === "toggle") {
        const name = String((body && body.name) || "").trim();
        if (typeof skillsToggle !== "function") return sendJson(res, 501, { ok: false, error: "skills-unavailable" });
        skillsToggle(name, Boolean(body && body.enabled));
        return sendJson(res, 200, buildSkillsState());
      }
      if (op === "import") {
        if (typeof skillsImport !== "function") return sendJson(res, 501, { ok: false, error: "skills-unavailable" });
        if (!body || !body.data) return sendJson(res, 400, { ok: false, error: "需要 data（base64 的 .zip 技能包）" });
        const imported = await skillsImport({
          filename: body && body.filename,
          data: body && body.data,
        });
        return sendJson(res, 200, buildSkillsState({ imported: (imported && imported.imported) || [] }));
      }
      if (op === "remove") {
        const name = String((body && body.name) || "").trim();
        if (typeof skillsRemove !== "function") return sendJson(res, 501, { ok: false, error: "skills-unavailable" });
        skillsRemove(name);
        return sendJson(res, 200, buildSkillsState());
      }
      return sendJson(res, 400, { ok: false, error: "op" });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: String((e && e.message) || e) });
    }
  };

  ctx.effect(() => webServer.register({ kind: "exact", path: "/genn/scope", handler: scopeHandler }), "infinite-gen-n: scope route");
  ctx.effect(() => webServer.register({ kind: "exact", path: "/genn/armor", handler: armorHandler }), "infinite-gen-n: armor route");
  ctx.effect(() => webServer.register({ kind: "exact", path: "/genn/rewind", handler: rewindHandler }), "infinite-gen-n: rewind route");
  ctx.effect(() => webServer.register({ kind: "exact", path: "/genn/update-check", handler: updateCheckHandler }), "infinite-gen-n: update-check route");
  ctx.effect(() => webServer.register({ kind: "exact", path: "/genn/skills", handler: skillsHandler }), "infinite-gen-n: skills route");
  return true;
}
