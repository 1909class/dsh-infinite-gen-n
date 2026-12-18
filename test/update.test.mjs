import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import {
  compareVersions,
  releaseFromApi,
  parseSums,
  checkUpdate,
  resetReleaseCache,
  downloadRelease,
  findInstallSites,
  installIntoProfile,
  applyUpdate,
  readPreferences,
  writePreferences,
  localVersion,
  REPO,
  PACKAGE,
} from "../lib/update.js";

const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

function tempHome(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "genn-update-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function releaseJson(version, digest, extra = {}) {
  const tag = "v" + version;
  return {
    tag_name: tag,
    name: `无限N代 v${version}`,
    draft: false,
    prerelease: false,
    published_at: "2026-12-18T00:00:00Z",
    html_url: `https://github.com/${REPO}/releases/tag/${tag}`,
    body: "notes",
    assets: [
      {
        name: `${PACKAGE}-${version}.tgz`,
        size: 4,
        digest: "sha256:" + digest,
        browser_download_url: `https://github.com/${REPO}/releases/download/${tag}/${PACKAGE}-${version}.tgz`,
      },
      {
        name: `${PACKAGE}-${version}.zip`,
        size: 1,
        browser_download_url: `https://github.com/${REPO}/releases/download/${tag}/${PACKAGE}-${version}.zip`,
      },
    ],
    ...extra,
  };
}

function bytesResponse(buf) {
  return {
    ok: true,
    status: 200,
    headers: { get: (k) => (k.toLowerCase() === "content-length" ? String(buf.length) : null) },
    arrayBuffer: async () => buf,
    json: async () => JSON.parse(buf.toString("utf8")),
  };
}

test("compareVersions handles prerelease suffixes and numeric identifiers", () => {
  assert.equal(compareVersions("2.9.5", "2.9.4"), 1);
  assert.equal(compareVersions("2.9.5", "2.9.5"), 0);
  assert.equal(compareVersions("v2.9.5", "2.9.5"), 0);
  assert.equal(compareVersions("2.9.0", "2.9.0-zhuzhuzihan.1"), 1);
  assert.equal(compareVersions("2.9.0-rc.2", "2.9.0"), -1);
  assert.equal(compareVersions("2.9.0-rc.10", "2.9.0-rc.2"), 1);
  assert.equal(compareVersions("2.10.0", "2.9.9"), 1);
});

test("releaseFromApi keeps only stable vX.Y.Z releases with a .tgz asset", () => {
  const digest = "a".repeat(64);
  const good = releaseFromApi(releaseJson("2.9.6", digest));
  assert.equal(good.version, "2.9.6");
  assert.equal(good.tgz.digest, digest);
  assert.equal(good.zip.url.endsWith(`.zip`), true);
  assert.equal(releaseFromApi(releaseJson("2.9.6", digest, { draft: true })), null);
  assert.equal(releaseFromApi(releaseJson("2.9.6-rc.1", digest)), null);
  const noTgz = releaseJson("2.9.6", digest);
  noTgz.assets = noTgz.assets.filter((a) => a.name.endsWith(".zip"));
  assert.equal(releaseFromApi(noTgz), null);
});

test("parseSums reads the matching file line", () => {
  const text = [
    "a".repeat(64) + "  other.tgz",
    "b".repeat(64) + " *" + `${PACKAGE}-2.9.6.tgz`,
    "",
  ].join("\n");
  assert.equal(parseSums(text, `${PACKAGE}-2.9.6.tgz`), "b".repeat(64));
  assert.equal(parseSums(text, "missing.tgz"), "");
});

test("checkUpdate reports a newer release and keeps the legacy fields", async (t) => {
  resetReleaseCache();
  const buf = Buffer.from("pkg-bytes");
  const digest = sha(buf);
  const latest = localVersion();
  const parts = latest.split(".").map((n) => parseInt(n, 10));
  const newer = `${parts[0]}.${parts[1]}.${(parts[2] || 0) + 1}`;
  const rel = releaseJson(newer, digest);
  const fakeFetch = async (url) => {
    if (String(url).includes("/releases?per_page=20")) {
      return bytesResponse(Buffer.from(JSON.stringify([rel])));
    }
    throw new Error("unexpected " + url);
  };
  const r = await checkUpdate({ fresh: true, fetchImpl: fakeFetch });
  assert.equal(r.ok, true);
  assert.equal(r.currentVersion, latest);
  assert.equal(r.latestVersion, newer);
  assert.equal(r.hasUpdate, true);
  assert.equal(r.source, "github-release");
  assert.equal(r.tgzUrl, rel.assets[0].browser_download_url);
  assert.equal(r.downloadUrl, rel.assets[0].browser_download_url);
  assert.equal(r.assetDigest, digest);
});

test("downloadRelease verifies sha256 and stores under the state directory", async (t) => {
  const home = tempHome(t);
  const buf = Buffer.from("hello tarball");
  const digest = sha(buf);
  const release = releaseFromApi(releaseJson("2.9.6", digest));
  const fakeFetch = async (url) => {
    if (url === release.tgz.url) return bytesResponse(buf);
    throw new Error("unexpected " + url);
  };
  const r = await downloadRelease(release, { home, fetchImpl: fakeFetch });
  assert.equal(r.sha256, digest);
  assert.equal(fs.readFileSync(r.file, "utf8"), "hello tarball");
  assert.equal(r.file.startsWith(path.join(home, "dsh-infinite-gen-n", "downloads", "v2.9.6")), true);

  const bad = { ...release, tgz: { ...release.tgz, digest: "0".repeat(64) } };
  await assert.rejects(() => downloadRelease(bad, { home, fetchImpl: fakeFetch }), /SHA256/);
});

test("findInstallSites finds profiles that depend on the plugin", (t) => {
  const home = tempHome(t);
  const mk = (name, pkg) => {
    const dir = path.join(home, "profiles", name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(pkg));
  };
  mk("web", { dependencies: { [PACKAGE]: "1.0.0" } });
  mk("desktop", { dependencies: {}, dsh: { profile: { bundles: [PACKAGE] } } });
  mk("other", { dependencies: { "something-else": "1.0.0" } });
  const sites = findInstallSites(home).map((s) => s.profile).sort();
  assert.deepEqual(sites, ["desktop", "web"]);
});

test("applyUpdate downloads, verifies, installs and reports needRestart", async (t) => {
  const home = tempHome(t);
  const dir = path.join(home, "profiles", "web");
  fs.mkdirSync(path.join(dir, "node_modules", PACKAGE), { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({
    dependencies: { [PACKAGE]: "https://example.invalid/old.tgz" },
    dsh: { profile: { bundles: [PACKAGE] } },
  }));
  fs.writeFileSync(path.join(dir, "node_modules", PACKAGE, "package.json"), JSON.stringify({ version: localVersion() }));

  const buf = Buffer.from("tgz");
  const digest = sha(buf);
  const parts = localVersion().split(".").map((n) => parseInt(n, 10));
  const newer = `${parts[0]}.${parts[1]}.${(parts[2] || 0) + 1}`;
  const rel = releaseJson(newer, digest);
  const fakeFetch = async (url) => {
    if (String(url).includes("/releases?per_page=20")) return bytesResponse(Buffer.from(JSON.stringify([rel])));
    if (String(url) === rel.assets[0].browser_download_url) return bytesResponse(buf);
    throw new Error("unexpected " + url);
  };
  const seen = [];
  const runInstall = (site, file) => {
    seen.push({ profile: site.profile, file });
    fs.writeFileSync(path.join(dir, "node_modules", PACKAGE, "package.json"), JSON.stringify({ version: newer }));
  };

  resetReleaseCache();
  const r = await applyUpdate({ home, fetchImpl: fakeFetch, runInstall });
  assert.equal(r.ok, true);
  assert.equal(r.applied, true);
  assert.equal(r.needRestart, true);
  assert.equal(r.version, newer);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].profile, "web");
  // 旧 URL 依赖在安装前被改成本地 file:，避免 pnpm 再解析旧 URL
  const pkgAfter = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  assert.match(pkgAfter.dependencies[PACKAGE], /^file:/);
  const backups = fs.readdirSync(path.join(home, "dsh-infinite-gen-n", "backups"));
  assert.equal(backups.length, 1);
});

test("installIntoProfile rolls back package.json when the installer fails", (t) => {
  const home = tempHome(t);
  const dir = path.join(home, "profiles", "web");
  fs.mkdirSync(path.join(dir, "node_modules", PACKAGE), { recursive: true });
  const original = JSON.stringify({ dependencies: { [PACKAGE]: "https://example.invalid/old.tgz" } }, null, 2) + "\n";
  fs.writeFileSync(path.join(dir, "package.json"), original);
  fs.writeFileSync(path.join(dir, "node_modules", PACKAGE, "package.json"), JSON.stringify({ version: "1.0.0" }));
  const file = path.join(home, "pkg.tgz");
  fs.writeFileSync(file, "x");
  assert.throws(
    () => installIntoProfile({ profile: "web", dir }, file, "2.0.0", { home, runInstall: () => { throw new Error("boom"); } }),
    /boom/,
  );
  assert.equal(fs.readFileSync(path.join(dir, "package.json"), "utf8"), original);
});

test("update preferences default on/off/6h and round-trip", (t) => {
  const home = tempHome(t);
  assert.deepEqual(readPreferences(home), { autoCheck: true, autoInstall: false, intervalHours: 6 });
  const next = writePreferences({ autoInstall: true, intervalHours: 12 }, home);
  assert.equal(next.autoInstall, true);
  assert.equal(next.intervalHours, 12);
  assert.equal(readPreferences(home).autoInstall, true);
  const clamped = writePreferences({ intervalHours: 9999 }, home);
  assert.equal(clamped.intervalHours, 168);
});
