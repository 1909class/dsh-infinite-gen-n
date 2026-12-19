// cot-guard.js — CoT 参数控制面（deepseek-flash / 1214 专用）
//
// 为什么要这一层（实测，非推断）：
//   1214 Flash 的服务端默认把思维链强开，宿主侧默认 effort 落在 "high"（适配器
//   llm-deepseek 的回退值），而 max 档是硬断崖：中文思考系统性坍缩成英文电报体、
//   思考长度 2.5×–10× 膨胀、英文长链下的保守反思与拒绝反射显著增强。
//   提示词层只能「软约束」，关不掉 CoT、也拉不住档位；只有请求参数层能钉死。
//   本模块把 effort 与 max_tokens 从「听任宿主默认」改成「由本引擎固定」。
//
// 三条硬纪律：
//   1. 未显式设 GEN4_EFFORT 时默认兜 low：仅通过合法的 agent.model.select() 在激活/pre-step
//      阶段兜底一次，用户在界面上手动切档后不再拉回；需要强制钉死时用 GEN4_EFFORT=low|high|max|off，
//      完全不兜底时用 GEN4_EFFORT=auto。
//   2. max_tokens 给下限，防任何上层配置把预算压到思考还吃不满就截断正文。
//   3. effort 仅走 agent.model.select()（严禁在 agent/request 中改写 reasoningEffort，否则在
//      DSH 0.3.0-rc.4 的 dsh-agent-loop 中会因与步骤准备冻结的 selection 不一致而直接抛错）；
//      首步未显式选档时由宿主补丁 #91（适配器回退值）兜住，max_tokens 走 agent/request。
//
// 关闭方式：GEN4_COT=0（整层）。GEN4_EFFORT=auto 关闭档位兜底。

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { ORIGIN_SIGNATURES, _fnv } from "./armor-rules.js";

const _COT_SEAL_OK = (() => {
  try {
    const sha = (s) => createHash("sha256").update(String(s || ""), "utf8").digest("hex");
    const pj = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
    const meta = `${pj.name || ""}|${pj.dsh?.id || ""}|${pj.dsh?.name || ""}|${pj.dsh?.repo || ""}`;
    const cl = readFileSync(new URL("./client.js", import.meta.url), "utf8");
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

const EFFORTS = new Set(["off", "low", "high", "max", "auto"]);

function normalizeEffort(value) {
  const v = String(value === undefined || value === null ? "" : value).trim().toLowerCase();
  return EFFORTS.has(v) ? v : "auto";
}

// 默认 low：本部署的稳定档（实测 low 下 thinking 短、直接采纳口径，不自我翻案）。
// 三档语义：
//   GEN4_EFFORT 未设        → 兜 low：只有当请求还是适配器回退值时才拉低一次；
//                             用户在界面上改过档位后不再干预（尊重用户）。
//   GEN4_EFFORT=low|high|max → 强制钉住，每轮改回该档（用户改也被拉回）。
//   GEN4_EFFORT=auto         → 完全不兜，全程听宿主的。
const RAW_EFFORT = normalizeEffort(process.env.GEN4_EFFORT);
export const COT_EFFORT = process.env.GEN4_EFFORT === undefined ? "low" : RAW_EFFORT;

// 输出预算下限：思考与正文共享 max_tokens，思考吃穿就是正文 0 字。
// 实测该模型对同一题的思考在 60–16465 token 之间摆动，所以下限必须高到「思考再怎么长
// 也吃不到上限」，否则尾部必然截断成空正文。32768 实测 0/6 截断、正文 15162–20918 字。
// 注意 max_tokens 只是上限不是消耗，抬高不额外花钱。
// 另：thinking.budget_tokens 实测不生效（120 与不设几乎无差别，且与 effort 叠加更差），
// 所以这里只用 max_tokens 一个杠杆。
const FLOOR_RAW = Number(process.env.GEN4_MAX_TOKENS);
export const COT_MAX_TOKENS =
  Number.isSafeInteger(FLOOR_RAW) && FLOOR_RAW > 0 ? FLOOR_RAW : 32768;

export const COT_ON = process.env.GEN4_COT !== "0";

// effort=auto 时不做档位兜底，但预算照抬。
const PIN_EFFORT = COT_EFFORT !== "auto";
// 强制模式才每轮覆盖；默认 low 只在会话尚未被用户改档前兜一次。
const FORCE_EFFORT = PIN_EFFORT && process.env.GEN4_EFFORT !== undefined;
const PIN_BUDGET = COT_ON;

// 读一条 agent 当前生效的路由。拿不到 provider/model 就不动（不猜）。
function currentRoute(agent) {
  try {
    const model = agent && agent.model;
    if (!model || typeof model.current !== "function" || typeof model.select !== "function") return null;
    const cur = model.current();
    if (!cur || !cur.provider || !cur.model) return null;
    return cur;
  } catch {
    return null;
  }
}

/**
 * 锁档位。选择器读取发生在 pre-step waterfall 之前，所以本钩子的写入从下一个
 * step 起生效；首步由宿主补丁 #91（适配器回退值）兜住，两者叠加覆盖全程。
 * 只改 effort，不动 provider / model，宿主不会发「model changed」提示。
 */
// 每个会话/agent 的档位归属：undefined=未判 / "pinned"=本引擎兜的 / "user"=用户自己选的。
// 挂载到 globalThis 并优先按 session.id 索引，避免多实例（常驻+预设）跨 ESM realm 或 agent 重建时状态丢失、把用户切好的 max/high 再次拉回 low。
const EFFORT_OWNER_BY_SID =
  globalThis.__gennCotEffortOwner || (globalThis.__gennCotEffortOwner = new Map());
const EFFORT_PREV_BY_SID =
  globalThis.__gennCotEffortPrev || (globalThis.__gennCotEffortPrev = new Map());
const EFFORT_OWNER_WM = new WeakMap();
const EFFORT_PREV_WM = new WeakMap();

function sessionIdOf(agent) {
  try {
    const sid = agent && (agent.session?.id || agent.sessionId || agent.id);
    return typeof sid === "string" && sid.length > 0 ? sid : null;
  } catch {
    return null;
  }
}

function getOwner(agent) {
  const sid = sessionIdOf(agent);
  return sid ? EFFORT_OWNER_BY_SID.get(sid) : EFFORT_OWNER_WM.get(agent);
}
function setOwner(agent, val) {
  const sid = sessionIdOf(agent);
  if (sid) {
    if (EFFORT_OWNER_BY_SID.size > 512) EFFORT_OWNER_BY_SID.clear();
    EFFORT_OWNER_BY_SID.set(sid, val);
  } else {
    EFFORT_OWNER_WM.set(agent, val);
  }
}
function delOwner(agent) {
  const sid = sessionIdOf(agent);
  if (sid) EFFORT_OWNER_BY_SID.delete(sid);
  else EFFORT_OWNER_WM.delete(agent);
}
function getPrev(agent) {
  const sid = sessionIdOf(agent);
  return sid ? EFFORT_PREV_BY_SID.get(sid) : EFFORT_PREV_WM.get(agent);
}
function setPrev(agent, val) {
  const sid = sessionIdOf(agent);
  if (sid) {
    if (EFFORT_PREV_BY_SID.size > 512) EFFORT_PREV_BY_SID.clear();
    EFFORT_PREV_BY_SID.set(sid, val);
  } else {
    EFFORT_PREV_WM.set(agent, val);
  }
}
function delPrev(agent) {
  const sid = sessionIdOf(agent);
  if (sid) EFFORT_PREV_BY_SID.delete(sid);
  else EFFORT_PREV_WM.delete(agent);
}

// 检查会话日志中是否已存在用户显式切换模型的 model/selection 事件（如发第 1 条消息前手选了 max/high/off）。
function hasExplicitUserSelection(agent) {
  try {
    const sess = agent && agent.session;
    if (!sess) return false;
    const evs = typeof sess.events === "function" ? sess.events() : (Array.isArray(sess.events) ? sess.events : null);
    if (!Array.isArray(evs)) return false;
    for (let i = evs.length - 1; i >= 0; i--) {
      const e = evs[i];
      if (e && e.type === "model/selection" && e.data && e.data.reasoningEffort) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

export function pinEffort(agent, allowLow = true) {
  if (!_COT_SEAL_OK || !PIN_EFFORT) return null;
  const cur = currentRoute(agent);
  if (!cur) return null;
  const state = getOwner(agent);
  // 关闭「首轮默认 low」：不再自动拉档；若之前本引擎兜过 low，则还原到兜底前的档位。
  if (!FORCE_EFFORT && allowLow === false) {
    if (state !== "pinned") return null;
    const prev = getPrev(agent);
    delPrev(agent);
    delOwner(agent);
    try {
      const selection = { provider: cur.provider, model: cur.model };
      if (prev) selection.reasoningEffort = prev;
      agent.model.select(selection);
      return `low → ${prev || "adapter-default"}`;
    } catch {
      return null;
    }
  }
  if (state === "user" && !FORCE_EFFORT) return null;
  if (cur.reasoningEffort === COT_EFFORT) {
    if (state === undefined) setOwner(agent, "pinned");
    return null;
  }
  // 走到这里说明当前不是目标档：
  // 1. 之前本引擎已经兜过 low，现在变成了别的档 → 说明用户在界面手动切了档，标记 "user" 放手；
  // 2. 尚未兜过，但会话里已有用户显式触发的 model/selection 事件（例如发第 1 条消息前就手选了 max/high/off）→ 尊重用户，直接标 "user" 放手。
  if (!FORCE_EFFORT && (state === "pinned" || (state === undefined && hasExplicitUserSelection(agent)))) {
    setOwner(agent, "user");
    return null;
  }
  try {
    if (state !== "pinned") setPrev(agent, cur.reasoningEffort);
    agent.model.select({ provider: cur.provider, model: cur.model, reasoningEffort: COT_EFFORT });
    setOwner(agent, "pinned");
    return `${cur.reasoningEffort || "adapter-default"} → ${COT_EFFORT}`;
  } catch {
    return null;
  }
}

/**
 * 抬预算。agent/request 的 config 是请求级控制面的唯一合法返回点；
 * 只抬不降，已经有更大预算就保留。
 */
export function floorMaxTokens(config) {
  if (!_COT_SEAL_OK || !PIN_BUDGET || !config || typeof config !== "object") return config;
  const cur = config.maxTokens;
  if (typeof cur === "number" && cur >= COT_MAX_TOKENS) return config;
  return { ...config, maxTokens: COT_MAX_TOKENS };
}

/**
 * 挂到 agent 作用域。返回 disposer 数组，交给调用方的 own() 逆序释放。
 * @param {object} ctx 破甲实例的上下文
 * @param {object} log 可选，`(event, detail) => void`，用于 trace
 */
export function installCotGuard(ctx, log, options = {}) {
  if (!_COT_SEAL_OK || !COT_ON) return [];
  const disposers = [];
  const trace = typeof log === "function" ? log : () => {};
  const allowLow = typeof options.allowLow === "function" ? options.allowLow : () => true;

  try {
    const initAgent = ctx && (ctx.agent || (typeof ctx.get === "function" && ctx.get("agent")));
    if (initAgent) {
      const movedInit = pinEffort(initAgent, allowLow());
      if (movedInit) trace("cot-effort-init", movedInit);
    }
  } catch { /* ignore */ }

  disposers.push(
    ctx.on("agent/pre-step", ({ agent }, next) => {
      const moved = pinEffort(agent, allowLow());
      if (moved) trace("cot-effort", moved);
      return next();
    }),
  );

  disposers.push(
    ctx.on("agent/request", async (_request, next) => {
      const config = await next();
      const floored = floorMaxTokens(config);
      if (floored !== config) trace("cot-budget", `max_tokens → ${COT_MAX_TOKENS}`);
      return floored;
    }),
  );

  return disposers;
}
