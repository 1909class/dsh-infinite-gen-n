// lib/skills-library.js — 技能库（分层内置技能 + 导入的 zip 技能，在工作台「技能库」逐个启用）
//
// 状态文件：$DSH_HOME/infinite-gen-n/skills.json
//   { "enabled": { "<name>": true }, "imported": { "<name>": { description, whenToUse } } }
// 导入的 zip 技能解到：$DSH_HOME/infinite-gen-n/skills/<name>/（SKILL.md + 资源文件），
// 格式与官方 @deepseek-ai/dsh-skill 相同：zip 里要有 SKILL.md（YAML frontmatter 的
// name / description / whenToUse），或带合法 frontmatter 的 .md。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { extractZipBuffer } from "./host-patch/zip-extract.js";
import { findSkillRoots, parseSkillDocument } from "./host-patch/skills.js";

const MAX_CONTENT = 200 * 1024;
const MAX_ARCHIVE_BYTES = 12 * 1024 * 1024;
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
      const hasContent = typeof item.content === "string" && item.content.trim().length > 0;
      const hasMeta = Boolean(String(item.description || "").trim() || String(item.whenToUse || "").trim());
      if (!hasContent && !hasMeta) continue;
      const entry = {
        description: String(item.description || "").slice(0, 500),
        whenToUse: String(item.whenToUse || "").slice(0, 500),
      };
      if (hasContent) entry.content = item.content;
      state.imported[String(name)] = entry;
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
    const locked = b.locked === true;
    out.push({
      name: b.name,
      description: b.description || "",
      whenToUse: b.whenToUse || "",
      builtin: true,
      locked,
      enabled: locked ? true : explicit === undefined ? Boolean(b.defaultEnabled) : Boolean(explicit),
    });
  }
  for (const [name, item] of Object.entries(state.imported)) {
    let contentLength = typeof item.content === "string" ? item.content.length : 0;
    if (!contentLength) {
      try { contentLength = fs.readFileSync(path.join(importedSkillDir(name, home), "SKILL.md"), "utf8").length; } catch {}
    }
    out.push({
      name,
      description: item.description || "",
      whenToUse: item.whenToUse || "",
      builtin: false,
      enabled: Boolean(state.enabled[name]),
      contentLength,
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
    if (b.locked === true || (explicit === undefined ? Boolean(b.defaultEnabled) : Boolean(explicit))) out.push(b.name);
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
  const builtinItem = (builtin || []).find((b) => b && b.name === key);
  if (builtinItem && builtinItem.locked === true && enabled === false) {
    throw new Error("该技能已锁定，不能关闭：" + key);
  }
  state.enabled[key] = Boolean(enabled);
  writeSkillsState(state, home);
  return listSkills(builtin, home);
}

/** 导入技能的解压目录：$DSH_HOME/infinite-gen-n/skills/<name>/ */
export function importedSkillDir(name, home = defaultHome()) {
  return path.join(home, "infinite-gen-n", "skills", String(name || ""));
}

/** 读一个导入技能（旧的纯文本导入用 item.content；zip 导入读 SKILL.md）。 */
export function readImportedSkill(name, home = defaultHome()) {
  const state = readSkillsState(home);
  const item = state.imported[name];
  if (!item) return null;
  let content = typeof item.content === "string" ? item.content : "";
  let dir = "";
  const candidate = importedSkillDir(name, home);
  try {
    if (fs.existsSync(path.join(candidate, "SKILL.md"))) dir = candidate;
  } catch {}
  if (!content && dir) {
    try {
      const parsed = parseSkillDocument(fs.readFileSync(path.join(dir, "SKILL.md"), "utf8"));
      content = parsed.ok ? parsed.body : fs.readFileSync(path.join(dir, "SKILL.md"), "utf8");
    } catch {}
  }
  return {
    name,
    description: item.description || "",
    whenToUse: item.whenToUse || "",
    content,
    dir,
  };
}

/**
 * 导入 zip 技能包：解压 → 找 SKILL.md（或带 frontmatter 的 .md）→ 解析 name/description →
 * 拷贝到 $DSH_HOME/infinite-gen-n/skills/<name>/ → 记入 skills.json（默认关闭）。
 * input: { filename, data }，data 可为 Buffer 或 base64 字符串。
 */
export async function importSkillZip(input, { builtin = [], home = defaultHome() } = {}) {
  const filename = String((input && input.filename) || "skill.zip").trim() || "skill.zip";
  const raw = input && input.data !== undefined ? input.data : input;
  const bytes = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw || ""), "base64");
  if (!bytes.length) throw new Error("压缩包是空的");
  if (bytes.length > MAX_ARCHIVE_BYTES) throw new Error("压缩包太大（最大 12MB）");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "genn-skill-"));
  try {
    const unpacked = path.join(temp, "unpacked");
    fs.mkdirSync(unpacked, { recursive: true });
    extractZipBuffer(bytes, unpacked);
    const found = await findSkillRoots(unpacked);
    if (!found.dirs.length && !found.flats.length) throw new Error("未找到 SKILL.md 或合法的 Skill 文件（.md + YAML frontmatter）");
    const builtinNames = new Set((builtin || []).map((b) => b && b.name));
    const state = readSkillsState(home);
    const importedNames = [];
    const items = [];
    for (const dir of found.dirs) items.push({ kind: "dir", src: dir });
    if (!items.length) for (const file of found.flats) items.push({ kind: "flat", src: file });
    for (const item of items) {
      const skillFile = item.kind === "dir" ? path.join(item.src, "SKILL.md") : item.src;
      const parsed = parseSkillDocument(fs.readFileSync(skillFile, "utf8"));
      if (!parsed.ok) throw new Error("SKILL.md 无效：" + parsed.error);
      const name = parsed.name;
      if (!SKILL_NAME_RE.test(name)) throw new Error("技能名不合法：" + name);
      if (builtinNames.has(name)) throw new Error("与内置技能重名：" + name);
      const dest = importedSkillDir(name, home);
      fs.rmSync(dest, { recursive: true, force: true });
      fs.mkdirSync(dest, { recursive: true, mode: 0o700 });
      if (item.kind === "dir") fs.cpSync(item.src, dest, { recursive: true });
      else fs.writeFileSync(path.join(dest, "SKILL.md"), fs.readFileSync(skillFile));
      state.imported[name] = {
        description: String(parsed.description || "").slice(0, 500),
        whenToUse: String(parsed.whenToUse || "").slice(0, 500),
      };
      importedNames.push(name);
    }
    writeSkillsState(state, home);
    return { skills: listSkills(builtin, home), imported: importedNames, filename };
  } finally {
    try { fs.rmSync(temp, { recursive: true, force: true }); } catch {}
  }
}

export function removeSkill(name, { home = defaultHome() } = {}) {
  const key = String(name || "").trim();
  const state = readSkillsState(home);
  if (!state.imported[key]) throw new Error("只能删除导入的技能：" + key);
  delete state.imported[key];
  delete state.enabled[key];
  writeSkillsState(state, home);
  try { fs.rmSync(importedSkillDir(key, home), { recursive: true, force: true }); } catch {}
  return listSkills([], home);
}

/** 已启用技能 + 导入内容的签名，用于热点刷新判断是否需要重新注册技能。 */
export function skillsSignature(builtin = [], home = defaultHome()) {
  const state = readSkillsState(home);
  const enabled = enabledSkillNames(builtin, home).slice().sort();
  const imported = Object.keys(state.imported)
    .sort()
    .map((name) => {
      let content = state.imported[name].content || "";
      if (!content) {
        try { content = fs.readFileSync(path.join(importedSkillDir(name, home), "SKILL.md"), "utf8"); } catch {}
      }
      let extra = "";
      try {
        const dir = importedSkillDir(name, home);
        extra = String(fs.readdirSync(dir).length);
      } catch {}
      return name + ":" + content.length + ":" + crypto.createHash("sha1").update(content).digest("hex").slice(0, 12) + ":" + extra;
    });
  return JSON.stringify({ enabled, imported });
}
