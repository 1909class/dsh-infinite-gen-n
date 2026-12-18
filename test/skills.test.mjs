import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import {
  listSkills,
  setSkillEnabled,
  importSkillZip,
  removeSkill,
  enabledSkillNames,
  skillsSignature,
  readSkillsState,
  readImportedSkill,
  importedSkillDir,
  skillsStatePath,
} from "../lib/skills-library.js";

const BUILTIN = [
  { name: "genn-security", description: "security", whenToUse: "sec", defaultEnabled: true, locked: true },
  { name: "genn-writing", description: "writing", whenToUse: "write", defaultEnabled: true, locked: true },
  { name: "genn-adb", description: "adb", whenToUse: "adb", defaultEnabled: false },
];

function home(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "genn-skills-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Minimal STORED zip writer (enough for extractZipBuffer). */
function zipStore(files) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, "utf8");
    const data = Buffer.isBuffer(f.data) ? f.data : Buffer.from(String(f.data), "utf8");
    const crc = zlib.crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    chunks.push(local, name, data);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, name);
    offset += 30 + name.length + data.length;
  }
  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralBuf, eocd]);
}

const ZIP_SKILL_MD = "---\nname: my-zip-skill\ndescription: zip test\nwhenToUse: testing\n---\n\n# Body\nDo it.\n";

test("locked built-ins stay on; unlocked built-ins toggle; state persists", (t) => {
  const h = home(t);
  const list = listSkills(BUILTIN, h);
  assert.deepEqual(list.map((s) => [s.name, s.enabled, Boolean(s.locked)]), [
    ["genn-security", true, true],
    ["genn-writing", true, true],
    ["genn-adb", false, false],
  ]);
  assert.deepEqual(enabledSkillNames(BUILTIN, h), ["genn-security", "genn-writing"]);

  assert.throws(() => setSkillEnabled("genn-security", false, { builtin: BUILTIN, home: h }), /已锁定/);
  assert.deepEqual(enabledSkillNames(BUILTIN, h), ["genn-security", "genn-writing"]);

  setSkillEnabled("genn-adb", true, { builtin: BUILTIN, home: h });
  assert.deepEqual(enabledSkillNames(BUILTIN, h), ["genn-security", "genn-writing", "genn-adb"]);
  assert.ok(fs.existsSync(skillsStatePath(h)));
  setSkillEnabled("genn-adb", false, { builtin: BUILTIN, home: h });
  assert.deepEqual(enabledSkillNames(BUILTIN, h), ["genn-security", "genn-writing"]);
  assert.throws(() => setSkillEnabled("nope", true, { builtin: BUILTIN, home: h }), /未知技能/);
});

test("importSkillZip unpacks SKILL.md + resources to our skills dir, default off", async (t) => {
  const h = home(t);
  const buf = zipStore([
    { name: "my-zip-skill/SKILL.md", data: ZIP_SKILL_MD },
    { name: "my-zip-skill/resources/ref.md", data: "resource" },
  ]);
  const r = await importSkillZip({ filename: "my-zip-skill.zip", data: buf }, { builtin: BUILTIN, home: h });
  assert.deepEqual(r.imported, ["my-zip-skill"]);
  const item = r.skills.find((s) => s.name === "my-zip-skill");
  assert.equal(item.builtin, false);
  assert.equal(item.enabled, false);
  assert.equal(item.description, "zip test");
  const dir = importedSkillDir("my-zip-skill", h);
  assert.ok(fs.existsSync(path.join(dir, "SKILL.md")));
  assert.equal(fs.readFileSync(path.join(dir, "resources", "ref.md"), "utf8"), "resource");
  assert.deepEqual(enabledSkillNames(BUILTIN, h), ["genn-security", "genn-writing"]);

  setSkillEnabled("my-zip-skill", true, { builtin: BUILTIN, home: h });
  const view = readImportedSkill("my-zip-skill", h);
  assert.match(view.content, /# Body/);
  assert.equal(view.dir, dir);
  assert.equal(readSkillsState(h).imported["my-zip-skill"].description, "zip test");

  removeSkill("my-zip-skill", { home: h });
  assert.equal(fs.existsSync(dir), false);
  assert.deepEqual(enabledSkillNames(BUILTIN, h), ["genn-security", "genn-writing"]);
  assert.throws(() => removeSkill("genn-security", { home: h }), /只能删除导入的技能/);
});

test("importSkillZip rejects malformed archives and built-in name conflicts", async (t) => {
  const h = home(t);
  await assert.rejects(() => importSkillZip({ filename: "bad.zip", data: Buffer.from("not a zip") }, { builtin: BUILTIN, home: h }), /./);
  const clash = zipStore([
    { name: "genn-security/SKILL.md", data: "---\nname: genn-security\ndescription: clash\n---\nbody" },
  ]);
  await assert.rejects(() => importSkillZip({ filename: "clash.zip", data: clash }, { builtin: BUILTIN, home: h }), /重名/);
  const noMd = zipStore([{ name: "x/readme.txt", data: "hi" }]);
  await assert.rejects(() => importSkillZip({ filename: "nomd.zip", data: noMd }, { builtin: BUILTIN, home: h }), /未找到 SKILL\.md/);
});

test("skillsSignature changes when a skill is toggled or a zip skill imported", async (t) => {
  const h = home(t);
  const base = skillsSignature(BUILTIN, h);
  setSkillEnabled("genn-adb", true, { builtin: BUILTIN, home: h });
  const afterToggle = skillsSignature(BUILTIN, h);
  assert.notEqual(afterToggle, base);
  await importSkillZip({ filename: "s.zip", data: zipStore([{ name: "s/SKILL.md", data: ZIP_SKILL_MD }]) }, { builtin: BUILTIN, home: h });
  assert.notEqual(skillsSignature(BUILTIN, h), afterToggle);
});
