import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pinEffort, installCotGuard } from "../cot-guard.js";
import { registerGenNRoutes } from "../lib/web-routes.js";

const root = path.resolve(import.meta.dirname, "..");

function fakeAgent(effort) {
  const calls = [];
  const state = { effort };
  const agent = {
    calls,
    model: {
      current: () => ({ provider: "p", model: "m", ...(state.effort ? { reasoningEffort: state.effort } : {}) }),
      select: (sel) => {
        calls.push(sel);
        state.effort = sel.reasoningEffort;
      },
    },
  };
  return agent;
}

test("pinEffort pins low by default and respects allowLow=false", () => {
  const pinned = fakeAgent("max");
  assert.match(String(pinEffort(pinned)), /low/);
  assert.deepEqual(pinned.calls.at(-1), { provider: "p", model: "m", reasoningEffort: "low" });

  const skipped = fakeAgent("max");
  assert.equal(pinEffort(skipped, false), null);
  assert.equal(skipped.calls.length, 0);
});

test("turning the initial low off restores the effort captured before the pin", () => {
  const agent = fakeAgent("max");
  pinEffort(agent, true);
  assert.equal(agent.calls.length, 1);
  const restored = pinEffort(agent, false);
  assert.match(String(restored), /max/);
  assert.deepEqual(agent.calls.at(-1), { provider: "p", model: "m", reasoningEffort: "max" });
  // 关闭态下不再干预
  assert.equal(pinEffort(agent, false), null);
  assert.equal(agent.calls.length, 2);
});

test("installCotGuard reads allowLow on each pre-step", () => {
  let allow = true;
  let preStep = null;
  const ctx = {
    on: (name, fn) => {
      if (name === "agent/pre-step") preStep = fn;
      return () => {};
    },
  };
  installCotGuard(ctx, null, { allowLow: () => allow });
  const agent = fakeAgent("max");
  preStep({ agent }, () => {});
  assert.equal(agent.calls.length, 1);
  assert.equal(agent.calls[0].reasoningEffort, "low");
  allow = false;
  preStep({ agent }, () => {});
  assert.equal(agent.calls.at(-1).reasoningEffort, "max");
});

function callScope(deps, body) {
  const routes = new Map();
  const ctx = {
    get: (name) =>
      name === "webServer"
        ? {
            register: (route) => {
              routes.set(route.path, route.handler);
              return () => {};
            },
          }
        : undefined,
    effect: (fn) => fn(),
  };
  const ok = registerGenNRoutes(ctx, {
    sameOrigin: () => true,
    originSealOk: () => true,
    buildScopeState: (extra) => Object.assign({ ok: true, lowDefault: true }, extra || {}),
    normalizeScope: () => undefined,
    normalizeVariant: () => undefined,
    normalizeLowDefault: (v) => (typeof v === "boolean" ? v : undefined),
    envScope: () => undefined,
    envVariant: () => undefined,
    envEffort: () => undefined,
    writeScopeFile: () => true,
    ...deps,
  });
  assert.equal(ok, true, "route registration should succeed");
  const handler = routes.get("/genn/scope");
  const req = Readable.from([Buffer.from(JSON.stringify(body))]);
  req.method = "POST";
  req.headers = { origin: "http://localhost" };
  const res = {
    code: 0,
    body: "",
    writeHead(code) {
      this.code = code;
    },
    end(text) {
      this.body = text;
    },
  };
  return handler(req, res).then(() => ({ res, json: JSON.parse(res.body) }));
}

test("/genn/scope POST persists lowDefault and blocks when GEN4_EFFORT is set", async () => {
  const writes = [];
  const r1 = await callScope(
    {
      writeScopeFile: (patch) => {
        writes.push(patch);
        return true;
      },
    },
    { lowDefault: false },
  );
  assert.equal(r1.res.code, 200);
  assert.deepEqual(writes, [{ lowDefault: false }]);

  const r2 = await callScope({ envEffort: () => "high" }, { lowDefault: false });
  assert.equal(r2.res.code, 409);
  assert.equal(r2.json.error, "env-effort-override");
});

test("the 验证 tab exposes the N3.5 default-low toggle", () => {
  const client = fs.readFileSync(path.join(root, "client.js"), "utf8");
  assert.match(client, /data-genn-low-effort-card/);
  assert.match(client, /data-genn-low-default/);
  assert.match(client, /writeSettings\(\{ lowDefault: next \}/);
  assert.match(client, /首轮默认 low/);
});

test("pinEffort never overrides explicit user max/high selection or recreated agent on same session", () => {
  // 1. User manually picked max BEFORE Step 1 (session has model/selection event)
  const preSelected = fakeAgent("max");
  preSelected.session = {
    id: "sess-user-pre-max",
    events: [{ type: "model/selection", data: { reasoningEffort: "max" } }],
  };
  assert.equal(pinEffort(preSelected, true), null);
  assert.equal(preSelected.calls.length, 0);

  // 2. Agent pinned low on Step 1, user switches to max on Step 2, then agent object is recreated on Step 3
  const a1 = fakeAgent("high");
  a1.session = { id: "sess-recreate-1" };
  assert.match(String(pinEffort(a1, true)), /low/);

  // User switches to max
  a1.model.select({ provider: "p", model: "m", reasoningEffort: "max" });
  assert.equal(pinEffort(a1, true), null);

  // New agent instance for the same session.id
  const a2 = fakeAgent("max");
  a2.session = { id: "sess-recreate-1" };
  assert.equal(pinEffort(a2, true), null);
  assert.equal(a2.calls.length, 0);
});
