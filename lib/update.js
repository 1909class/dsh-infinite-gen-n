// lib/update.js — 无限N代 自动更新器（Release 列表 + SHA256 校验 + 一键安装 + 回滚）
//
// 检测：GitHub Releases 列表（正式版 vX.Y.Z，必须带 .tgz 资产 + sha256），
//       5 分钟内存缓存；失败回退 raw main 的 package.json。
// 安装：下载 .tgz → 校验 SHA256 → 存到 $DSH_HOME/dsh-infinite-gen-n/downloads/<ref>/ →
//       备份 profile 的 package.json / pnpm-lock.yaml → `dsh plugin add file:<tgz>` →
//       校验安装后版本 → 失败回滚备份。
// 自动检查：preferences（autoCheck 默认开，autoInstall 默认关，intervalHours 默认 6），
//       状态写 update-status.json；成功自动安装后写 auto-update-guard.json（12h TTL）。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";

export const REPO = "Minglink/dsh-infinite-gen-n";
export const PACKAGE = "dsh-infinite-gen-n";
const RELEASE_TAG = /^v\d+\.\d+\.\d+$/;
const LIST_TTL_MS = 5 * 60 * 1000;
const NET_TIMEOUT_MS = 12000;
const MAX_UPDATE_BYTES = 50 * 1024 * 1024;
const GUARD_TTL_MS = 12 * 60 * 60 * 1000;
const DOWNLOAD_HOSTS = new Set([
  "github.com",
  "codeload.github.com",
  "api.github.com",
  "raw.githubusercontent.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
]);
const API_HEADERS = {
  accept: "application/vnd.github+json",
  "user-agent": "dsh-infinite-gen-n/" + localVersion(),
};

function defaultHome() {
  const env = process.env.DSH_HOME;
  if (env && String(env).trim()) return path.normalize(String(env).trim());
  return path.join(os.homedir(), ".dsh");
}

function stateDir(home = defaultHome()) {
  return path.join(home, "dsh-infinite-gen-n");
}

export function localVersion() {
  try {
    const pj = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    return String(pj.version || "0.0.0");
  } catch {
    return "0.0.0";
  }
}

/* ---------------- 版本比较（完整 semver，含 -pre） ---------------- */

export function splitVersion(raw) {
  const text = String(raw || "").trim().replace(/^v/i, "").split("+")[0];
  const cut = text.indexOf("-");
  const core = (cut >= 0 ? text.slice(0, cut) : text).split(".").map((n) => Number.parseInt(n, 10) || 0);
  return { core: [core[0] || 0, core[1] || 0, core[2] || 0], pre: cut >= 0 ? text.slice(cut + 1) : "" };
}

export function compareVersions(a, b) {
  const A = splitVersion(a);
  const B = splitVersion(b);
  for (let i = 0; i < 3; i += 1) {
    if (A.core[i] !== B.core[i]) return A.core[i] > B.core[i] ? 1 : -1;
  }
  if (!A.pre && !B.pre) return 0;
  if (!A.pre) return 1;
  if (!B.pre) return -1;
  const pa = A.pre.split(".");
  const pb = B.pre.split(".");
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    if (pa[i] === undefined) return -1;
    if (pb[i] === undefined) return 1;
    const na = /^\d+$/.test(pa[i]);
    const nb = /^\d+$/.test(pb[i]);
    if (na && nb) {
      const d = Number(pa[i]) - Number(pb[i]);
      if (d) return d > 0 ? 1 : -1;
    } else if (na !== nb) {
      return na ? -1 : 1;
    } else if (pa[i] !== pb[i]) {
      return pa[i] > pb[i] ? 1 : -1;
    }
  }
  return 0;
}

/* ---------------- 发行列表 ---------------- */

function assetDigest(asset) {
  const m = /^sha256:([a-f0-9]{64})$/i.exec(String((asset && asset.digest) || "").trim());
  return m ? m[1].toLowerCase() : "";
}

/** GitHub release JSON → 内部条目；不是 vX.Y.Z 正式版或缺 .tgz 资产返回 null。 */
export function releaseFromApi(row) {
  if (!row || row.draft || row.prerelease) return null;
  const tag = String(row.tag_name || "");
  if (!RELEASE_TAG.test(tag)) return null;
  const version = tag.slice(1);
  const assets = Array.isArray(row.assets) ? row.assets : [];
  const tgzName = `${PACKAGE}-${version}.tgz`;
  const tgz = assets.find((a) => a && a.name === tgzName);
  if (!tgz || !/^https:\/\/github\.com\//.test(String(tgz.browser_download_url || ""))) return null;
  const zip = assets.find((a) => a && a.name === `${PACKAGE}-${version}.zip`);
  const sums = assets.find((a) => a && (a.name === "SHA256SUMS.txt" || a.name === "SHA256SUMS"));
  return {
    ref: tag,
    version,
    name: String(row.name || tag),
    publishedAt: String(row.published_at || ""),
    htmlUrl: String(row.html_url || `https://github.com/${REPO}/releases/tag/${tag}`),
    notes: String(row.body || "").slice(0, 1200),
    tgz: { url: String(tgz.browser_download_url || ""), size: Number(tgz.size) || 0, digest: assetDigest(tgz) },
    zip: zip ? { url: String(zip.browser_download_url || "") } : null,
    sumsUrl: sums ? String(sums.browser_download_url || "") : "",
    latest: false,
  };
}

let cache = { at: 0, rows: [], error: "" };

export function resetReleaseCache() {
  cache = { at: 0, rows: [], error: "" };
}

export async function listReleases({ fresh = false, fetchImpl = globalThis.fetch } = {}) {
  const now = Date.now();
  if (!fresh && cache.at && now - cache.at < LIST_TTL_MS) {
    return { rows: cache.rows, error: cache.error, cached: true };
  }
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), NET_TIMEOUT_MS);
    let res;
    try {
      res = await fetchImpl(`https://api.github.com/repos/${REPO}/releases?per_page=20`, {
        headers: API_HEADERS,
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    if (!res || !res.ok) throw new Error("GitHub 返回状态 " + (res ? res.status : "?"));
    const data = await res.json();
    if (!Array.isArray(data)) throw new Error("发行列表无效");
    const rows = data
      .map(releaseFromApi)
      .filter(Boolean)
      .sort((a, b) => compareVersions(b.version, a.version));
    if (rows.length) rows[0].latest = true;
    cache = { at: Date.now(), rows, error: "" };
    return { rows, error: "" };
  } catch (e) {
    const error = String((e && e.message) || e);
    if (cache.rows.length) return { rows: cache.rows, error, cached: true, stale: true };
    cache = { at: 0, rows: [], error };
    return { rows: [], error };
  }
}

async function fetchRawMainVersion(fetchImpl = globalThis.fetch) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), NET_TIMEOUT_MS);
  try {
    const res = await fetchImpl(`https://raw.githubusercontent.com/${REPO}/main/package.json`, {
      headers: { "user-agent": API_HEADERS["user-agent"] },
      signal: ctrl.signal,
    });
    if (!res || !res.ok) return "";
    const pj = await res.json();
    return String((pj && pj.version) || "");
  } catch {
    return "";
  } finally {
    clearTimeout(timer);
  }
}

export async function checkUpdate({ fresh = false, fetchImpl = globalThis.fetch } = {}) {
  const currentVersion = localVersion();
  const listed = await listReleases({ fresh, fetchImpl });
  if (listed.rows.length) {
    const rel = listed.rows[0];
    const hasUpdate = compareVersions(rel.version, currentVersion) > 0;
    return {
      ok: true,
      source: "github-release",
      currentVersion,
      latestVersion: rel.version,
      hasUpdate,
      tagName: rel.ref,
      releaseName: rel.name,
      publishedAt: rel.publishedAt,
      htmlUrl: rel.htmlUrl,
      downloadUrl: rel.tgz.url,
      tgzUrl: rel.tgz.url,
      zipUrl: rel.zip ? rel.zip.url : "",
      sumsUrl: rel.sumsUrl,
      assetDigest: rel.tgz.digest,
      assetSize: rel.tgz.size,
      notes: rel.notes,
      releases: listed.rows.slice(0, 10).map((r) => ({
        ref: r.ref,
        version: r.version,
        latest: Boolean(r.latest),
        tgzUrl: r.tgz.url,
        digest: r.tgz.digest,
        size: r.tgz.size,
        publishedAt: r.publishedAt,
      })),
      degraded: listed.error || "",
      preferences: readPreferences(),
    };
  }
  const remote = await fetchRawMainVersion(fetchImpl);
  if (remote) {
    return {
      ok: true,
      source: "github-main",
      currentVersion,
      latestVersion: remote,
      hasUpdate: compareVersions(remote, currentVersion) > 0,
      tagName: "v" + remote,
      releaseName: "v" + remote,
      publishedAt: "",
      htmlUrl: `https://github.com/${REPO}/releases`,
      downloadUrl: "",
      tgzUrl: "",
      zipUrl: "",
      sumsUrl: "",
      notes: "",
      degraded: listed.error || "",
      preferences: readPreferences(),
    };
  }
  return {
    ok: false,
    currentVersion,
    error: listed.error || "无法读取 GitHub 发行列表",
    preferences: readPreferences(),
  };
}

/* ---------------- 下载 + 校验 ---------------- */

export function parseSums(text, fileName) {
  for (const line of String(text || "").split(/\r?\n/)) {
    const m = /^([a-f0-9]{64})\s+\*?(.+)$/i.exec(line.trim());
    if (m && m[2].trim() === fileName) return m[1].toLowerCase();
  }
  return "";
}

export async function fetchBuffer(url, { fetchImpl = globalThis.fetch, timeout = NET_TIMEOUT_MS, maxBytes = MAX_UPDATE_BYTES } = {}) {
  let current = String(url || "");
  for (let hop = 0; hop <= 5; hop += 1) {
    let u;
    try {
      u = new URL(current);
    } catch {
      throw new Error("下载地址无效：" + current);
    }
    if (u.protocol !== "https:") throw new Error("只允许 https 下载：" + current);
    if (!DOWNLOAD_HOSTS.has(u.hostname)) throw new Error("不允许的下载主机：" + u.hostname);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    let res;
    try {
      res = await fetchImpl(current, { redirect: "manual", headers: { "user-agent": API_HEADERS["user-agent"] }, signal: ctrl.signal });
    } finally {
      clearTimeout(timer);
    }
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers && typeof res.headers.get === "function" ? res.headers.get("location") : "";
      if (!loc) throw new Error("重定向缺少 Location");
      current = new URL(loc, current).href;
      continue;
    }
    if (!res.ok) throw new Error("下载失败：HTTP " + res.status);
    const len = res.headers && typeof res.headers.get === "function" ? Number(res.headers.get("content-length") || 0) : 0;
    if (len && len > maxBytes) throw new Error("安装包过大：" + len + " 字节");
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) throw new Error("安装包过大：" + buf.length + " 字节");
    return buf;
  }
  throw new Error("重定向次数过多");
}

function sha256Hex(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

/** 下载 + SHA256 校验 + 落盘到 $DSH_HOME/dsh-infinite-gen-n/downloads/<ref>/。 */
export async function downloadRelease(release, { home = defaultHome(), fetchImpl = globalThis.fetch } = {}) {
  if (!release || !release.tgz || !release.tgz.url) throw new Error("该版本没有可安装的 .tgz 资产");
  const fileName = `${PACKAGE}-${release.version}.tgz`;
  let expected = String(release.tgz.digest || "");
  if (!/^[a-f0-9]{64}$/i.test(expected) && release.sumsUrl) {
    const sumsBuf = await fetchBuffer(release.sumsUrl, { fetchImpl, maxBytes: 128 * 1024 });
    expected = parseSums(sumsBuf.toString("utf8"), fileName);
  }
  if (!/^[a-f0-9]{64}$/i.test(expected)) throw new Error("发行包缺少可用的 SHA256 校验值（无 asset digest，也没有 SHA256SUMS.txt）");
  const bytes = await fetchBuffer(release.tgz.url, { fetchImpl });
  const actual = sha256Hex(bytes);
  if (actual !== expected.toLowerCase()) throw new Error(`安装包 SHA256 校验失败（期望 ${expected.toLowerCase()}，实际 ${actual}）`);
  const dir = path.join(stateDir(home), "downloads", release.ref);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, fileName);
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, bytes);
  fs.renameSync(tmp, file);
  return { file, sha256: actual, size: bytes.length };
}

/* ---------------- profile 定位 + 安装 ---------------- */

/** 找出所有依赖了 dsh-infinite-gen-n 的 profile（$DSH_HOME/profiles/<name>/package.json）。 */
export function findInstallSites(home = defaultHome()) {
  const root = path.join(home, "profiles");
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(root, entry.name);
    let pkg;
    try {
      pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
    } catch {
      continue;
    }
    const deps = (pkg && pkg.dependencies) || {};
    const bundles = pkg && pkg.dsh && pkg.dsh.profile && Array.isArray(pkg.dsh.profile.bundles) ? pkg.dsh.profile.bundles : [];
    if (Object.prototype.hasOwnProperty.call(deps, PACKAGE) || bundles.includes(PACKAGE)) {
      out.push({ profile: entry.name, dir });
    }
  }
  return out;
}

/** 找当前 DSH 的 CLI：GEN4_DSH_CLI > process.argv[1] > 桌面端内置 @deepseek-ai/dsh/lib/bin.js > PATH 里的 dsh。 */
export function resolveDshCli({ env = process.env, argv = process.argv, execPath = process.execPath } = {}) {
  const explicit = String(env.GEN4_DSH_CLI || env.DSH_CLI || "").trim();
  if (explicit) return explicit;
  const self = argv && argv[1] ? String(argv[1]) : "";
  if (self && /(?:(?:^|[\\/])dsh(?:\.(?:[cm]?js|cmd|exe))?|@deepseek-ai[\\/]dsh[\\/]lib[\\/]bin\.js)$/i.test(self)) {
    try {
      if (fs.existsSync(self)) return self;
    } catch {}
  }
  const desktopCandidates = [];
  const dshInstall = String(env.DSH_INSTALL_DIR || "").trim();
  if (dshInstall) {
    desktopCandidates.push(path.join(dshInstall, "node_modules", "@deepseek-ai", "dsh", "lib", "bin.js"));
  }
  if (execPath) {
    const exeDir = path.dirname(execPath);
    for (const resBase of [path.join(exeDir, "resources"), path.resolve(exeDir, "..", "Resources")]) {
      desktopCandidates.push(
        path.join(resBase, "app", "dsh", "node_modules", "@deepseek-ai", "dsh", "lib", "bin.js"),
        path.join(resBase, "app.asar", "dsh", "node_modules", "@deepseek-ai", "dsh", "lib", "bin.js"),
      );
    }
  }
  for (const cand of desktopCandidates) {
    try {
      if (fs.existsSync(cand)) return cand;
    } catch {}
  }
  const dirs = String(env.PATH || env.Path || "").split(path.delimiter);
  for (const dir of dirs) {
    if (!dir) continue;
    for (const name of process.platform === "win32" ? ["dsh.cmd", "dsh.exe", "dsh.bat", "dsh"] : ["dsh"]) {
      const p = path.join(dir, name);
      try {
        if (fs.existsSync(p)) return p;
      } catch {}
    }
  }
  return "";
}

function defaultRunInstall(site, file, home) {
  const cli = resolveDshCli();
  if (!cli) throw new Error("找不到 dsh CLI：请设置 GEN4_DSH_CLI，或确保 dsh 在 PATH 中");
  const isJs = /\.(?:[cm]?js)$/i.test(cli);
  const command = isJs ? process.execPath : cli;
  const baseArgs = isJs ? [cli] : [];
  const args = [...baseArgs, "plugin", "--profile", site.profile, "add", "file:" + file];
  const env = { ...process.env, DSH_HOME: home, DSH_PROFILE: site.profile };
  if (process.versions && process.versions.electron) env.ELECTRON_RUN_AS_NODE = "1";
  try {
    execFileSync(command, args, {
      cwd: site.dir,
      env,
      timeout: 180000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (e) {
    const stderr = e && e.stderr ? String(e.stderr).slice(-800) : "";
    throw new Error("dsh plugin add 失败：" + ((e && e.message) || e) + (stderr ? " :: " + stderr : ""));
  }
}

function backupProfile(site, home) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = path.join(stateDir(home), "backups", stamp, site.profile);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const name of ["package.json", "pnpm-lock.yaml"]) {
    const src = path.join(site.dir, name);
    try {
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(dir, name));
    } catch {}
  }
  return dir;
}

function restoreProfile(site, backupDir) {
  for (const name of ["package.json", "pnpm-lock.yaml"]) {
    const from = path.join(backupDir, name);
    const to = path.join(site.dir, name);
    try {
      if (fs.existsSync(from)) fs.copyFileSync(from, to);
    } catch {}
  }
}

function installedVersionOf(site) {
  try {
    const pj = JSON.parse(fs.readFileSync(path.join(site.dir, "node_modules", PACKAGE, "package.json"), "utf8"));
    return String(pj.version || "");
  } catch {
    return "";
  }
}

/**
 * 安装一个已下载的 tgz 到指定 profile：
 * 备份 package.json / pnpm-lock.yaml → 旧的 URL 依赖先改成本地 file:（避免 pnpm 再去解析旧 URL）
 * → 调 dsh plugin add file:<tgz> → 校验安装版本 → 失败回滚。
 */
export function installIntoProfile(site, file, version, { home = defaultHome(), runInstall = defaultRunInstall } = {}) {
  const backup = backupProfile(site, home);
  const pkgFile = path.join(site.dir, "package.json");
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgFile, "utf8"));
    const spec = pkg && pkg.dependencies ? pkg.dependencies[PACKAGE] : "";
    if (typeof spec === "string" && /^https?:/i.test(spec)) {
      pkg.dependencies[PACKAGE] = "file:" + path.relative(site.dir, file).split(path.sep).join("/");
      fs.writeFileSync(pkgFile, JSON.stringify(pkg, null, 2) + "\n");
    }
  } catch {
    // package.json 读不了就让下面的安装失败并回滚
  }
  try {
    runInstall(site, file, home);
    const got = installedVersionOf(site);
    if (got !== version) throw new Error(`安装后版本不符（期望 ${version}，实际 ${got || "未安装"}）`);
    return { profile: site.profile, dir: site.dir, ok: true, version: got, backup };
  } catch (e) {
    restoreProfile(site, backup);
    throw new Error(`${site.profile}: ${String((e && e.message) || e)}（已回滚 package.json/lock 备份 ${backup}）`);
  }
}

/** 安装一个 release 到所有已安装的 profile。 */
export async function applyUpdate({ ref = "", home = defaultHome(), fetchImpl = globalThis.fetch, runInstall = defaultRunInstall } = {}) {
  const listed = await listReleases({ fresh: true, fetchImpl });
  if (!listed.rows.length) return { ok: false, applied: false, error: listed.error || "没有可安装的正式发行版本" };
  const release = ref ? listed.rows.find((r) => r.ref === ref || r.version === String(ref).replace(/^v/i, "")) : listed.rows[0];
  if (!release) return { ok: false, applied: false, error: `发行列表里没有 ${ref}` };
  let downloaded;
  try {
    downloaded = await downloadRelease(release, { home, fetchImpl });
  } catch (e) {
    return { ok: false, applied: false, error: String((e && e.message) || e), version: release.version };
  }
  const sites = findInstallSites(home);
  if (!sites.length) return { ok: false, applied: false, error: "未找到安装了 dsh-infinite-gen-n 的 profile", version: release.version };
  const targets = [];
  for (const site of sites) {
    if (installedVersionOf(site) === release.version) {
      targets.push({ profile: site.profile, ok: true, applied: false, skipped: "current", version: release.version });
      continue;
    }
    try {
      const r = installIntoProfile(site, downloaded.file, release.version, { home, runInstall });
      targets.push({ ...r, applied: true });
    } catch (e) {
      targets.push({ profile: site.profile, ok: false, error: String((e && e.message) || e), applied: false });
    }
  }
  const applied = targets.some((t) => t.applied);
  const ok = targets.every((t) => t.ok);
  return {
    ok,
    applied,
    version: release.version,
    ref: release.ref,
    file: downloaded.file,
    sha256: downloaded.sha256,
    targets,
    needRestart: applied,
    error: ok ? "" : targets.filter((t) => !t.ok).map((t) => t.error).join("；"),
  };
}

/* ---------------- 偏好 / 状态 / 自动检查 ---------------- */

export function readPreferences(home = defaultHome()) {
  const defaults = { autoCheck: true, autoInstall: false, intervalHours: 6 };
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(stateDir(home), "update-preferences.json"), "utf8"));
    const value = { ...defaults, ...(raw && typeof raw === "object" ? raw : {}) };
    value.autoCheck = value.autoCheck !== false;
    value.autoInstall = value.autoInstall === true;
    value.intervalHours = Math.min(168, Math.max(1, Number(value.intervalHours) || 6));
    return value;
  } catch {
    return defaults;
  }
}

export function writePreferences(patch, home = defaultHome()) {
  const next = { ...readPreferences(home), ...(patch && typeof patch === "object" ? patch : {}) };
  next.autoCheck = next.autoCheck !== false;
  next.autoInstall = next.autoInstall === true;
  next.intervalHours = Math.min(168, Math.max(1, Number(next.intervalHours) || 6));
  try {
    const dir = stateDir(home);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(dir, "update-preferences.json"), JSON.stringify(next, null, 2) + "\n");
  } catch {}
  return next;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

export function readUpdateStatus(home = defaultHome()) {
  return readJson(path.join(stateDir(home), "update-status.json")) || null;
}

function writeUpdateStatus(value, home = defaultHome()) {
  try {
    const dir = stateDir(home);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(dir, "update-status.json"), JSON.stringify(value, null, 2) + "\n");
  } catch {}
}

function readGuard(home) {
  return readJson(path.join(stateDir(home), "auto-update-guard.json")) || null;
}

function writeGuard(version, home) {
  try {
    const dir = stateDir(home);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(dir, "auto-update-guard.json"), JSON.stringify({ version, at: new Date().toISOString() }, null, 2) + "\n");
  } catch {}
}

function guardFresh(guard, now = Date.now()) {
  if (!guard || !guard.at) return false;
  const at = Date.parse(guard.at);
  return Number.isFinite(at) && now - at < GUARD_TTL_MS;
}

let scheduler = null;

/** 自动检查调度：启动 30s 后检查一次，之后每 intervalHours 小时检查；autoInstall 时自动安装。 */
export function startUpdateScheduler({ home = defaultHome(), fetchImpl = globalThis.fetch, runInstall = defaultRunInstall } = {}) {
  if (scheduler) return scheduler.stop;
  let stopped = false;
  let timer = null;

  const run = async () => {
    if (stopped) return;
    const prefs = readPreferences(home);
    if (!prefs.autoCheck) return;
    let check;
    try {
      check = await checkUpdate({ fresh: true, fetchImpl });
    } catch (e) {
      writeUpdateStatus({ checkedAt: new Date().toISOString(), hasUpdate: null, error: String((e && e.message) || e) }, home);
      return;
    }
    writeUpdateStatus({
      checkedAt: new Date().toISOString(),
      availableVersion: check.latestVersion || "",
      hasUpdate: check.ok ? Boolean(check.hasUpdate) : null,
      error: check.ok ? "" : String(check.error || ""),
    }, home);
    if (!prefs.autoInstall || !check.ok || !check.hasUpdate) return;
    const guard = readGuard(home);
    if (guardFresh(guard) && guard.version === check.latestVersion) return;
    const result = await applyUpdate({ ref: check.tagName, home, fetchImpl, runInstall });
    writeUpdateStatus({
      checkedAt: new Date().toISOString(),
      availableVersion: check.latestVersion,
      hasUpdate: !result.ok,
      pendingVersion: result.applied ? result.version : "",
      restartRequired: Boolean(result.applied),
      error: result.ok ? "" : String(result.error || ""),
    }, home);
    if (result.applied) writeGuard(result.version, home);
  };

  const schedule = (ms) => {
    if (stopped) return;
    timer = setTimeout(async () => {
      try {
        await run();
      } catch {}
      const next = readPreferences(home);
      schedule(Math.max(1, next.intervalHours) * 3600 * 1000);
    }, ms);
    if (timer && typeof timer.unref === "function") timer.unref();
  };

  schedule(30000);
  scheduler = {
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      scheduler = null;
    },
  };
  return scheduler.stop;
}
