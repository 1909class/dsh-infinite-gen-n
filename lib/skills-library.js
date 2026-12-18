// lib/skills-library.js — 技能库（分层内置技能 + 导入技能，默认全部关闭，在工作台「技能库」逐个启用）
//
// 状态文件：$DSH_HOME/infinite-gen-n/skills.json
//   { "enabled": { "<name>": true }, "imported": { "<name>": { description, whenToUse, content } } }
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const MAX_CONTENT = 200 * 1024;
const SKILL_NAME_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/;

function defaultHome() {
  const env = process.env.DSH_HOME;
  if (env && String(env).trim()) return path.normalize(String(env).trim());
  return path.join(os.homedir(), ".dsh");
}

export function skillsStatePath(home = defaultHome()) {
  return path.join(home, "infinite-gen-n", "skills.json");
}

function emptyState() {
  return { enabled: {}, imported: {} };
}

function normalizeState(raw) {
  const state = emptyState();
  if (!raw || typeof raw !== "object") return state;
  if (raw.enabled && typeof raw.enabled === "object") {
    for (const [name, value] of Object.entries(raw.enabled)) {
      if (value === true || value === false) state.enabled[String(name)] = value;
    }
  }
  if (raw.imported && typeof raw.imported === "object") {
    for (const [name, item] of Object.entries(raw.imported)) {
      if (!item || typeof item !== "object") continue;
      if (typeof item.content !== "string" || !item.content.trim()) continue;
      state.imported[String(name)] = {
        description: String(item.description || "").slice(0, 500),
        whenToUse: String(item.whenToUse || "").slice(0, 500),
        content: item.content,
      };
    }
  }
  return state;
}

let cache = { file: "", mtimeMs: -1, state: null };

export function readSkillsState(home = defaultHome()) {
  const file = skillsStatePath(home);
  try {
    const st = fs.statSync(file);
    if (cache.file === file && cache.mtimeMs === st.mtimeMs && cache.state) return cache.state;
    const state = normalizeState(JSON.parse(fs.readFileSync(file, "utf8")));
    cache = { file, mtimeMs: st.mtimeMs, state };
    return state;
  } catch {
    const state = emptyState();
    cache = { file, mtimeMs: -1, state };
    return state;
  }
}

export function writeSkillsState(state, home = defaultHome()) {
  const file = skillsStatePath(home);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(normalizeState(state), null, 2) + "\n");
  try {
    cache = { file, mtimeMs: fs.statSync(file).mtimeMs, state: normalizeState(state) };
  } catch {}
}

/** 合并内置分层技能 + 导入技能，带 enabled 状态。 */
export function listSkills(builtin = [], home = defaultHome()) {
  const state = readSkillsState(home);
  const out = [];
  for (const b of builtin || []) {
    if (!b || !b.name) continue;
    const explicit = Object.prototype.hasOwnProperty.call(state.enabled, b.name) ? state.enabled[b.name] : undefined;
    out.push({
      name: b.name,
      description: b.description || "",
      whenToUse: b.whenToUse || "",
      builtin: true,
      enabled: explicit === undefined ? Boolean(b.defaultEnabled) : Boolean(explicit),
    });
  }
  for (const [name, item] of Object.entries(state.imported)) {
    out.push({
      name,
      description: item.description || "",
      whenToUse: item.whenToUse || "",
      builtin: false,
      enabled: Boolean(state.enabled[name]),
      contentLength: item.content.length,
    });
  }
  return out;
}

/** 已启用的技能名（内置按其 defaultEnabled 默认值，导入默认关闭；过滤掉不存在的名字）。 */
export function enabledSkillNames(builtin = [], home = defaultHome()) {
  const state = readSkillsState(home);
  const out = [];
  for (const b of builtin || []) {
    if (!b || !b.name) continue;
    const explicit = Object.prototype.hasOwnProperty.call(state.enabled, b.name) ? state.enabled[b.name] : undefined;
    if (explicit === undefined ? Boolean(b.defaultEnabled) : Boolean(explicit)) out.push(b.name);
  }
  for (const name of Object.keys(state.imported)) {
    if (state.enabled[name] === true) out.push(name);
  }
  return out;
}

export function setSkillEnabled(name, enabled, { builtin = [], home = defaultHome() } = {}) {
  const key = String(name || "").trim();
  const state = readSkillsState(home);
  const known = new Set([...(builtin || []).map((b) => b && b.name), ...Object.keys(state.imported)]);
  if (!known.has(key)) throw new Error("未知技能：" + key);
  state.enabled[key] = Boolean(enabled);
  writeSkillsState(state, home);
  return listSkills(builtin, home);
}

/** 导入一个自定义技能（保存到 skills.json，默认关闭，需要再启用）。 */
export function importSkill(input, { builtin = [], home = defaultHome() } = {}) {
  const name = String((input && input.name) || "").trim();
  if (!SKILL_NAME_RE.test(name)) throw new Error("技能名只允许小写字母/数字/连字符/下划线，2-48 个字符");
  const builtinNames = new Set((builtin || []).map((b) => b && b.name));
  if (builtinNames.has(name)) throw new Error("与内置技能重名：" + name);
  const content = String((input && input.content) || "").trim();
  if (!content) throw new Error("技能内容为空");
  if (content.length > MAX_CONTENT) throw new Error("技能内容过长（上限 " + MAX_CONTENT + " 字符）");
  const state = readSkillsState(home);
  state.imported[name] = {
    description: String((input && input.description) || "").slice(0, 500),
    whenToUse: String((input && input.whenToUse) || "").slice(0, 500),
    content,
  };
  writeSkillsState(state, home);
  return listSkills(builtin, home);
}

export function removeSkill(name, { home = defaultHome() } = {}) {
  const key = String(name || "").trim();
  const state = readSkillsState(home);
  if (!state.imported[key]) throw new Error("只能删除导入的技能：" + key);
  delete state.imported[key];
  delete state.enabled[key];
  writeSkillsState(state, home);
  return listSkills([], home);
}

/** 已启用技能 + 导入内容的签名，用于热点刷新判断是否需要重新注册技能。 */
export function skillsSignature(builtin = [], home = defaultHome()) {
  const state = readSkillsState(home);
  const enabled = enabledSkillNames(builtin, home).slice().sort();
  const imported = Object.keys(state.imported)
    .sort()
    .map((name) => {
      const content = state.imported[name].content || "";
      return name + ":" + content.length + ":" + crypto.createHash("sha1").update(content).digest("hex").slice(0, 12);
    });
  return JSON.stringify({ enabled, imported });
}
