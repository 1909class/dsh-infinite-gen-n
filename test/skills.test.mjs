import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  listSkills,
  setSkillEnabled,
  importSkill,
  removeSkill,
  enabledSkillNames,
  skillsSignature,
  readSkillsState,
  skillsStatePath,
} from "../lib/skills-library.js";

const BUILTIN = [
  { name: "genn-security", description: "security", whenToUse: "sec", defaultEnabled: true },
  { name: "genn-writing", description: "writing", whenToUse: "write", defaultEnabled: true },
  { name: "genn-adb", description: "adb", whenToUse: "adb", defaultEnabled: false },
];

function home(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "genn-skills-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("built-in skills follow defaultEnabled; explicit toggle persists both ways", (t) => {
  const h = home(t);
  const list = listSkills(BUILTIN, h);
  assert.deepEqual(list.map((s) => [s.name, s.enabled, s.builtin]), [
    ["genn-security", true, true],
    ["genn-writing", true, true],
    ["genn-adb", false, true],
  ]);
  assert.deepEqual(enabledSkillNames(BUILTIN, h), ["genn-security", "genn-writing"]);

  setSkillEnabled("genn-security", false, { builtin: BUILTIN, home: h });
  assert.deepEqual(enabledSkillNames(BUILTIN, h), ["genn-writing"]);
  assert.equal(listSkills(BUILTIN, h).find((s) => s.name === "genn-security").enabled, false);

  setSkillEnabled("genn-security", true, { builtin: BUILTIN, home: h });
  setSkillEnabled("genn-adb", true, { builtin: BUILTIN, home: h });
  assert.deepEqual(enabledSkillNames(BUILTIN, h), ["genn-security", "genn-writing", "genn-adb"]);
  assert.equal(readSkillsState(h).enabled["genn-security"], true);
  assert.ok(fs.existsSync(skillsStatePath(h)));
});

test("unknown skill names are rejected", (t) => {
  const h = home(t);
  assert.throws(() => setSkillEnabled("nope", true, { builtin: BUILTIN, home: h }), /未知技能/);
});

test("importSkill validates name/content and starts disabled", (t) => {
  const h = home(t);
  assert.throws(() => importSkill({ name: "Bad Name", content: "x" }, { builtin: BUILTIN, home: h }), /技能名/);
  assert.throws(() => importSkill({ name: "genn-security", content: "x" }, { builtin: BUILTIN, home: h }), /重名/);
  assert.throws(() => importSkill({ name: "my-skill", content: "  " }, { builtin: BUILTIN, home: h }), /内容为空/);

  const list = importSkill({ name: "my-skill", description: "d", whenToUse: "w", content: "# hi" }, { builtin: BUILTIN, home: h });
  const item = list.find((s) => s.name === "my-skill");
  assert.equal(item.builtin, false);
  assert.equal(item.enabled, false);
  assert.equal(item.contentLength, 4);
  assert.deepEqual(enabledSkillNames(BUILTIN, h), ["genn-security", "genn-writing"]);

  setSkillEnabled("my-skill", true, { builtin: BUILTIN, home: h });
  assert.deepEqual(enabledSkillNames(BUILTIN, h), ["genn-security", "genn-writing", "my-skill"]);
  assert.equal(readSkillsState(h).imported["my-skill"].content, "# hi");

  removeSkill("my-skill", { home: h });
  assert.deepEqual(enabledSkillNames(BUILTIN, h), ["genn-security", "genn-writing"]);
  assert.throws(() => removeSkill("genn-security", { home: h }), /只能删除导入的技能/);
});

test("skillsSignature changes when a skill is toggled or imported", (t) => {
  const h = home(t);
  const base = skillsSignature(BUILTIN, h);
  setSkillEnabled("genn-writing", false, { builtin: BUILTIN, home: h });
  const afterToggle = skillsSignature(BUILTIN, h);
  assert.notEqual(afterToggle, base);
  importSkill({ name: "x-skill", content: "abc" }, { builtin: BUILTIN, home: h });
  assert.notEqual(skillsSignature(BUILTIN, h), afterToggle);
});
