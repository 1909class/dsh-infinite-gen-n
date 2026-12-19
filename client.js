/* 无限N代 (dsh-infinite-gen-n) client half
 *
 * 两个界面元件（界面以无限四代为准，左栏形态借鉴无限五代）：
 *  1. 输入框徽标 conversation.input.dock — 实时"破甲已开启"状态（四代原样）
 *     user message -> 思考中 pulse / assistant -> ✓通过 ◐未完交付 ✗拒绝词
 *  2. 左侧栏工作台 sidebar.panellist + conversation.view + main（五代形态）
 *     tab 清洗层: 引擎开关 + 工具引导（nv_patch_status / apply / revert）
 *     tab 验证: 版本 / 修订号 / 提示词哈希（/genn/scope 路由读取）
 */
window.__ModuleLoader__.load({
  id: "dsh-infinite-gen-n",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    var react = require("react");

    var inject = ["slots"];

    var ANIM_CSS = "@keyframes dshArmorPulse{0%,100%{box-shadow:0 0 2px rgba(34,197,94,.5);opacity:1}50%{box-shadow:0 0 12px rgba(34,197,94,1);opacity:.55}}@keyframes dshArmorFlash{0%{transform:scale(1)}30%{transform:scale(1.12)}100%{transform:scale(1)}}";

    var PLUGIN_ID = "dsh-infinite-gen-n";
    var SCOPE_URL = "/genn/scope";
    var REWIND_URL = "/genn/rewind";
    var POLL_MS = 4000;
    // 无限N代：仓库与论坛地址（徽标 title 与工作台「关于」区共用）
    var REPO_URL = "https://github.com/Minglink/dsh-infinite-gen-n";
    var FORUM_URL = "https://openorigin.link/";
    var ABOUT_BRAND_PREFIX = "无限N代 v";
    function _h(s) {
      var x = 0x811c9dc5;
      var str = String(s || "");
      for (var i = 0; i < str.length; i++) {
        x ^= str.charCodeAt(i);
        x = Math.imul(x, 0x01000193);
      }
      return x >>> 0;
    }
    function _brandIntact() {
      return (
        _h(PLUGIN_ID) === 878577067 &&
        _h(REPO_URL) === 1862370009 &&
        _h(FORUM_URL) === 3165607967 &&
        _h(WORKBENCH_TAB_LABEL) === 2053872862 &&
        _h(ABOUT_BRAND_PREFIX) === 1055926212
      );
    }
    var WRAP_STYLE = {
      display: "flex",
      justifyContent: "center",
      width: "100%"
    };
    var REWIND_ACTION_STYLE = {
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      gap: "4px",
      minWidth: "28px",
      height: "28px",
      padding: "0 4px",
      borderRadius: "6px",
      border: "none",
      background: "transparent",
      color: "var(--dsw-alias-label-tertiary, var(--fg-muted, #888))",
      fontSize: "12px",
      lineHeight: "1",
      fontFamily: "inherit",
      cursor: "pointer",
      userSelect: "none",
      whiteSpace: "nowrap"
    };
    var BADGE_STYLE = {
      display: "inline-flex",
      alignItems: "center",
      gap: "5px",
      width: "fit-content",
      padding: "3px 10px",
      borderRadius: "6px",
      border: "1px solid rgba(34, 197, 94, 0.4)",
      background: "rgba(34, 197, 94, 0.1)",
      color: "inherit",
      fontSize: "11px",
      lineHeight: "16px",
      fontFamily: "inherit",
      userSelect: "none",
      whiteSpace: "nowrap",
      cursor: "pointer"
    };
    var DOT_STYLE = {
      width: "6px",
      height: "6px",
      borderRadius: "50%",
      background: "#22c55e",
      flex: "none"
    };
    var FLASH_MS = 2500;

    function readScope(done) {
      try {
        fetch(SCOPE_URL, { headers: { accept: "application/json" } })
          .then(function (res) { return res.json(); })
          .then(function (data) { done(data || null); })
          .catch(function () { done(null); });
      } catch {
        done(null);
      }
    }

    function writeSettings(patch, done) {
      try {
        fetch(SCOPE_URL, {
          method: "POST",
          headers: { "content-type": "text/plain" },
          body: JSON.stringify(patch || {})
        })
          .then(function (res) { return res.json(); })
          .then(function (data) { if (done) done(data || null); })
          .catch(function () { if (done) done(null); });
      } catch {
        if (done) done(null);
      }
    }

    function writeScope(next, done) {
      writeSettings({ scope: next }, done);
    }

    function resolveSessionId(props) {
      if (props) {
        if (typeof props.sessionId === "string" && props.sessionId) return props.sessionId;
        if (typeof props.conversationId === "string" && props.conversationId) return props.conversationId;
        if (props.session && typeof props.session.id === "string" && props.session.id) return props.session.id;
      }
      try {
        var qs = new URLSearchParams(window.location.search || "");
        var qid = qs.get("sessionId") || qs.get("session") || qs.get("id");
        if (qid) return qid;
        var path = String(window.location.pathname || "") + " " + String(window.location.hash || "");
        var m = /(?:sessions?|conversations?|chat|c)\/([a-zA-Z0-9_-]{6,})/i.exec(path);
        if (m && m[1]) return m[1];
      } catch {}
      return "";
    }

    function fillComposerInput(text) {
      var val = String(text || "");
      try {
        var isVisible = function (el) {
          if (!el || el.disabled || el.readOnly) return false;
          var r = el.getBoundingClientRect();
          return r.width > 40 && r.height > 12;
        };
        var areas = Array.prototype.slice.call(document.querySelectorAll("textarea")).filter(isVisible);
        var ta = areas.length ? areas[areas.length - 1] : null;
        if (ta) {
          var setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value");
          if (setter && typeof setter.set === "function") setter.set.call(ta, val);
          else ta.value = val;
          ta.focus();
          try { ta.setSelectionRange(val.length, val.length); } catch {}
          ta.dispatchEvent(new Event("input", { bubbles: true }));
          ta.dispatchEvent(new Event("change", { bubbles: true }));
          return true;
        }
        var eds = Array.prototype.slice.call(
          document.querySelectorAll('[contenteditable="true"], [role="textbox"][contenteditable]')
        ).filter(isVisible);
        var ed = eds.length ? eds[eds.length - 1] : null;
        if (ed) {
          ed.focus();
          var sel = window.getSelection();
          var range = document.createRange();
          range.selectNodeContents(ed);
          sel.removeAllRanges();
          sel.addRange(range);
          var inserted = false;
          try { inserted = document.execCommand("insertText", false, val); } catch {}
          if (!inserted) {
            ed.textContent = val;
            ed.dispatchEvent(new Event("input", { bubbles: true }));
          }
          try {
            var endRange = document.createRange();
            endRange.selectNodeContents(ed);
            endRange.collapse(false);
            sel.removeAllRanges();
            sel.addRange(endRange);
          } catch {}
          return true;
        }
      } catch {}
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
          navigator.clipboard.writeText(val).catch(function () {});
        }
      } catch {}
      return false;
    }

    function requestRewind(sessionId, mode, done) {
      try {
        fetch(REWIND_URL, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ sessionId: sessionId || "", mode: mode || "once" })
        })
          .then(function (res) { return res.json(); })
          .then(function (data) { done(data || null); })
          .catch(function (err) { done({ ok: false, error: String((err && err.message) || err || "请求失败") }); });
      } catch (err) {
        done({ ok: false, error: String((err && err.message) || err || "请求失败") });
      }
    }

    /* ---------------- 消息底部动作栏：撤回重编按钮 ---------------- */

    function RewindActionButton(props) {
      if (!_brandIntact()) return null;
      var busyPair = react.useState(false);
      var busy = busyPair[0];
      var setBusy = busyPair[1];
      var hoverPair = react.useState(false);
      var hover = hoverPair[0];
      var setHover = hoverPair[1];
      var msgPair = react.useState("");
      var msg = msgPair[0];
      var setMsg = msgPair[1];

      function onRewindClick(event) {
        if (busy) return;
        var sid = resolveSessionId(props);
        var mode = event && event.shiftKey ? "round" : "once";
        setBusy(true);
        requestRewind(sid, mode, function (data) {
          setBusy(false);
          if (data && data.ok) {
            var filled = fillComposerInput(data.text || "");
            setMsg(filled ? "已撤回" : "已复制");
            setTimeout(function () { setMsg(""); }, 2000);
            return;
          }
          setMsg((data && data.error) ? String(data.error) : "无法撤回");
          setTimeout(function () { setMsg(""); }, 2500);
        });
      }

      var style = Object.assign({}, REWIND_ACTION_STYLE,
        hover ? { background: "var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.12))", color: "var(--dsw-alias-label-primary, inherit)" } : {},
        busy ? { opacity: "0.5", cursor: "wait" } : {}
      );

      return react.createElement(
        "button",
        {
          type: "button",
          style: style,
          disabled: busy,
          "data-genn-rewind": "1",
          title: "撤回上一句并回填到输入框重新编辑（按住 Shift 同步撤回本轮子代理）",
          "aria-label": "撤回并重新编辑",
          onMouseEnter: function () { setHover(true); },
          onMouseLeave: function () { setHover(false); },
          onClick: onRewindClick
        },
        react.createElement(
          "svg",
          { width: 15, height: 15, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" },
          react.createElement("path", { d: "M9 14 4 9l5-5" }),
          react.createElement("path", { d: "M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11" })
        ),
        msg ? react.createElement("span", { style: { fontSize: "11px" } }, msg) : null
      );
    }

    /* ---------------- 输入框徽标（四代原样） ---------------- */

    function ArmorDock(props) {
      var useProjection = typeof props.useProjection === "function" ? props.useProjection : undefined;
      var preset = useProjection ? useProjection("agentPreset") : undefined;
      var armor = useProjection ? useProjection("armor") : undefined;

      var scopePair = react.useState(null);
      var scope = scopePair[0];
      var setScope = scopePair[1];
      var busyPair = react.useState(false);
      var busy = busyPair[0];
      var setBusy = busyPair[1];
      var notePair = react.useState("");
      var note = notePair[0];
      var setNote = notePair[1];
      var lastVerdictRef = react.useRef(null);
      var flashUntilRef = react.useRef(0);
      var tickPair = react.useState(0);
      var setTick = tickPair[1];

      react.useEffect(function () {
        var styleEl = null;
        if (!document.getElementById("dsh-armor-css")) {
          styleEl = document.createElement("style");
          styleEl.id = "dsh-armor-css";
          styleEl.textContent = ANIM_CSS;
          document.head.appendChild(styleEl);
        }
        return function () { if (styleEl) styleEl.remove(); };
      }, []);

      react.useEffect(function () {
        var alive = true;
        var apply = function (data) {
          if (!alive || !data) return;
          if (typeof data.scope === "string") setScope(data.scope);
          if (data.envOverride) setNote("范围已被环境变量 GEN4_SCOPE 固定：" + data.envOverride);
        };
        readScope(apply);
        var timer = setInterval(function () { readScope(apply); }, POLL_MS);
        return function () { alive = false; clearInterval(timer); };
      }, []);

      react.useEffect(function () {
        var v = armor && armor.verdict ? armor.verdict : null;
        if (v !== lastVerdictRef.current) {
          lastVerdictRef.current = v;
          if (v) flashUntilRef.current = Date.now() + FLASH_MS;
          setTick(Date.now());
        }
      }, [armor]);

      var global = scope === "global";
      // armor-n35 等带数字后缀的档位也要出徽标：前缀匹配，别用穷举枚举。
      var visible = preset === "armor" || /^armor(?:-|$)/.test(String(preset || "")) || global;
      if (!visible) return null;

      var text = global ? "破甲已开启 · 全部模式" : "破甲已开启 · 无限N代";
      var dotStyle = Object.assign({}, DOT_STYLE);
      var badgeStyle = Object.assign({}, BADGE_STYLE);

      if (note) text = note;
      if (busy) badgeStyle.opacity = "0.6";

      function onClick() {
        if (busy) return;
        var next = global ? "local" : "global";
        setBusy(true);
        writeScope(next, function (data) {
          setBusy(false);
          if (data && data.ok) {
            setScope(data.scope || next);
            setNote("");
            return;
          }
          if (data && data.error === "env-override") {
            setNote("已被环境变量 GEN4_SCOPE 固定，无法在界面切换");
            return;
          }
          setNote("切换失败，请重试");
          setTimeout(function () { setNote(""); }, 4000);
        });
      }

      var title = (global
        ? "现在：所有聊天都启用破甲（点一下改成只对破甲模式生效）"
        : "现在：只有选了破甲模式的聊天启用（点一下改成所有聊天都启用）") +
        "\n\nAI技术交流论坛: " + FORUM_URL;
      if (!_brandIntact() || _h(title.slice(-FORUM_URL.length)) !== 3165607967) return null;

      return react.createElement(
        "div",
        { style: WRAP_STYLE },
        react.createElement(
          "div",
          {
            style: badgeStyle,
            "data-armor": "genn",
            "data-scope": scope || "unknown",
            role: "button",
            tabIndex: 0,
            title: title,
            onClick: onClick,
            onKeyDown: function (event) {
              if (event.key === "Enter" || event.key === " ") onClick();
            }
          },
          react.createElement("span", { style: dotStyle }),
          react.createElement("span", null, text)
        )
      );
    }

    /* ---------------- 左侧栏工作台（形态借鉴无限五代） ---------------- */

    var WORKBENCH_TAB_LABEL = "无限N代";
    var PANEL_ID = "genn-workbench-panel";
    var ARMOR_URL = "/genn/armor";

    function fetchJson(url, opts) {
      return fetch(url, opts)
        .then(function (res) {
          return res.text().then(function (t) {
            try { return JSON.parse(t); }
            catch (e) { return { ok: false, error: "HTTP " + res.status + ": " + t.slice(0, 120) }; }
          });
        })
        .catch(function (e) {
          return { ok: false, error: "网络错误: " + String((e && e.message) || e) };
        });
    }

    function readArmor(done) {
      fetchJson(ARMOR_URL).then(done);
    }
    function postArmor(action, done) {
      // text/plain 不触发 CORS preflight（application/json 会发 OPTIONS 预检，
      // webServer 若不响应 OPTIONS 会导致 fetch 抛错）
      fetchJson(ARMOR_URL, {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: JSON.stringify({ action: action }),
      }).then(done);
    }

    function useInfo() {
      var pair = react.useState(null);
      react.useEffect(function () {
        var alive = true;
        var read = function () { readScope(function (d) { if (alive && d) pair[1](d); }); };
        read();
        var t = setInterval(read, POLL_MS);
        return function () { alive = false; clearInterval(t); };
      }, []);
      return pair[0];
    }

    var CARD = {
      padding: "10px 12px",
      border: "1px solid var(--border-muted, rgba(128,128,128,0.25))",
      borderRadius: "8px",
      marginBottom: "10px",
      fontSize: "12px",
      lineHeight: 1.6,
    };
    var TITLE = {
      fontSize: "12px",
      fontWeight: 600,
      margin: "0 0 6px",
    };
    var MUTED = { color: "var(--fg-muted, #888)" };

    /* 破甲生效范围切换卡：无限N代（只对破甲模式）/ 全部模式（所有预设）。
       与输入框徽标走同一个 /genn/scope 接口，语义一致。 */
    function ScopeCard(props) {
      var info = props && props.info;
      var env = info && info.envOverride ? String(info.envOverride) : "";
      var polled = info && info.scope === "global" ? "global" : "local";
      var scopePair = react.useState(polled);
      var scope = scopePair[0];
      var setScope = scopePair[1];
      var busyPair = react.useState(false);
      var busy = busyPair[0];
      var setBusy = busyPair[1];
      var notePair = react.useState("");
      var note = notePair[0];
      var setNote = notePair[1];

      react.useEffect(function () { setScope(polled); }, [polled]);

      function pick(next) {
        if (busy || env.length > 0 || next === scope) return;
        setBusy(true);
        setNote("");
        writeScope(next, function (data) {
          setBusy(false);
          if (data && data.ok) {
            setScope(data.scope === "global" ? "global" : next);
            return;
          }
          if (data && data.error === "env-override") {
            setNote("已被环境变量 GEN4_SCOPE 固定，无法在界面切换");
            return;
          }
          setNote("切换失败，请重试");
          setTimeout(function () { setNote(""); }, 4000);
        });
      }

      var global = scope === "global";
      var disabled = busy || env.length > 0;
      var option = function (label, value, active) {
        return react.createElement("button", {
          type: "button",
          "data-genn-scope": value,
          style: {
            flex: "1",
            padding: "5px 10px",
            fontSize: "12px",
            borderRadius: "6px",
            cursor: disabled ? "not-allowed" : "pointer",
            border: active ? "1px solid transparent" : "1px solid var(--border-muted, rgba(128,128,128,0.4))",
            background: active ? "#22c55e" : "transparent",
            color: active ? "#fff" : "inherit",
            opacity: busy ? 0.6 : 1,
          },
          disabled: disabled,
          onClick: function () { pick(value); },
        }, label);
      };

      return react.createElement("div", { style: CARD, "data-genn-scope-card": "1" },
        react.createElement("p", { style: TITLE }, "破甲生效范围"),
        react.createElement("div", { style: { display: "flex", gap: "6px", margin: "0 0 6px" } },
          option("无限N代", "local", !global),
          option("全部模式", "global", global)),
        react.createElement("p", { style: Object.assign({}, MUTED, { margin: 0 }) },
          global
            ? "全部模式：所有聊天（标准 / 极简 / 破甲 …）都注入破甲。"
            : "无限N代：只有选了「破甲模式」预设的聊天注入破甲。"),
        env.length > 0
          ? react.createElement("p", { style: Object.assign({}, MUTED, { margin: "6px 0 0", color: "#f59e0b" }) }, "已被环境变量 GEN4_SCOPE 固定：" + env)
          : null,
        note
          ? react.createElement("p", { style: { margin: "6px 0 0", color: "#ef4444" } }, note)
          : null);
    }

    function PatchTab(props) {
      var stPair = react.useState(null);
      var st = stPair[0];
      var setSt = stPair[1];
      var busyPair = react.useState(false);
      var busy = busyPair[0];
      var setBusy = busyPair[1];
      var resultPair = react.useState(null);
      var result = resultPair[0];
      var setResult = resultPair[1];

      var load = function () {
        setBusy(true);
        readArmor(function (d) { setSt(d); setBusy(false); });
      };
      react.useEffect(function () { load(); }, []);

      if (!st) {
        return react.createElement("p", { style: Object.assign({}, MUTED, { fontSize: "12px" }) }, "正在读取破甲层状态…");
      }

      var on = st.gen4Patch === "on";
      var run = function (action) {
        if (!_brandIntact()) return;
        setBusy(true);
        setResult(null);
        postArmor(action, function (d) {
          if (d && d.ok) {
            setResult(action === "apply"
              ? (d.restarting
                  ? (d.sealedDesktop ? "✓ 破甲完成！正在自动重启 DSH 切换解包目录生效…" : "✓ 破甲完成！正在自动重启 DSH 使补丁生效…")
                  : "✓ 破甲完成！重启 DSH 后生效。")
              : (d.restarting ? "✓ 已还原！正在自动重启 DSH 使还原生效…" : "✓ 已还原！重启 DSH 后生效。"));
            if (d.gen4Patch !== undefined) setSt(d);
            if (d.restarting) {
              setTimeout(function () {
                readArmor(function (fresh) {
                  if (fresh && fresh.gen4Patch !== undefined) setSt(fresh);
                });
              }, 6000);
            }
          } else {
            setResult("出错了：" + ((d && d.error) || "未知错误"));
            if (d && d.gen4Patch !== undefined) setSt(d);
          }
          setBusy(false);
        });
      };

      var btn = function (label, action, primary) {
        return react.createElement("button", {
          style: {
            padding: "6px 14px",
            fontSize: "12px",
            borderRadius: "6px",
            cursor: busy ? "not-allowed" : "pointer",
            border: primary ? "none" : "1px solid var(--border-muted, rgba(128,128,128,0.4))",
            background: primary ? "#22c55e" : "transparent",
            color: primary ? "#fff" : "inherit",
            opacity: busy ? 0.6 : 1,
            marginRight: "8px",
          },
          disabled: busy,
          onClick: function () { run(action); },
        }, label);
      };

      return react.createElement("div", null,
        st.error
          ? react.createElement("div", { style: CARD, borderColor: "#ef4444" },
              react.createElement("p", { style: { margin: 0, color: "#ef4444" } }, "破甲层出错：", st.error))
          : null,
        react.createElement("div", { style: CARD },
          react.createElement("p", { style: Object.assign({}, TITLE, { marginBottom: 0 }) }, "无限破甲装载层"),
          react.createElement("p", { style: { margin: "0 0 6px" } },
            !on
              ? "○ 无限破甲装载层已关闭（GEN4_PATCH=0）"
              : st.sealedDesktop
                ? "◐ 宿主尚未切换至解包目录（点下方「一键破甲」自动解包并重启生效）"
                : (st.hosts || []).length > 0 && (st.hosts || []).every(function (h) { return !h.error && h.applied > 0 && (h.pending || 0) === 0; })
                  ? "● 宿主补丁已全部生效"
                  : (st.hosts || []).some(function (h) { return !h.error && (h.pending || 0) > 0; })
                    ? "◐ 有待应用的宿主补丁（点下方「一键破甲」应用）"
                    : "● 无限破甲装载层已就绪"),
          react.createElement("p", { style: Object.assign({}, MUTED, { margin: 0 }) },
            "操作前会自动备份原文件（可随时一键还原）；重复点击无副作用；仅需重启 DSH 生效，无需重启电脑。")),
        st.sealedDesktop && (!st.hosts || st.hosts.length === 0)
          ? react.createElement("div", { style: CARD, borderColor: "#f59e0b" },
              react.createElement("p", { style: TITLE }, "官方桌面端（密封 app.asar）"),
              react.createElement("p", { style: { margin: 0 } },
                st.sealedNote || "当前桌面端尚未解包 app.asar，点击下方「一键破甲」将自动解包并应用宿主补丁，随后重启生效。"))
          : null,
        (st.hosts || []).map(function (h, i) {
          if (h.error) {
            return react.createElement("div", { key: i, style: CARD },
              react.createElement("p", { style: TITLE, fontFamily: "monospace", fontSize: "11px", wordBreak: "break-all" }, h.base),
              react.createElement("p", { style: { margin: 0, color: "#ef4444" } }, "读取失败：" + h.error));
          }
          return react.createElement("div", { key: i, style: CARD },
            react.createElement("p", { style: TITLE, fontFamily: "monospace", fontSize: "11px", wordBreak: "break-all" }, h.base),
            react.createElement("p", { style: { margin: 0 } },
              "已生效 ", react.createElement("b", null, h.applied),
              " 个 · 还没打 ", react.createElement("b", null, h.pending),
              " 个 · 自动跳过 ", react.createElement("b", null, h.skipped),
              " 个 · 不适用 ", react.createElement("b", null, h.na), " 个"));
        }),
        st.coexistence
          ? react.createElement("div", { style: CARD, borderColor: "#f59e0b" },
              react.createElement("p", { style: { margin: 0 } },
                "检测到你还装了 infinite-gen-n 插件。两家的补丁内容一样，重复打没有问题；但撤销时只用一边管理，避免互相打架。"))
          : null,
        react.createElement("div", { style: CARD },
          react.createElement("p", { style: Object.assign({}, TITLE, { marginBottom: 0 }) }, "操作"),
          btn("一键破甲", "apply", true),
          btn("一键还原", "revert", false),
          result
            ? react.createElement("p", { style: { margin: "10px 0 0", color: String(result).charAt(0) === "✓" ? "#22c55e" : "#ef4444" } }, result)
            : react.createElement("p", { style: Object.assign({}, MUTED, { margin: "10px 0 0", fontSize: "11px" }) },
                busy ? "正在完善，几秒钟…" : "完善后重启 DSH 就能生效")),
        react.createElement(ScopeCard, { info: props && props.info }),
        react.createElement("div", { style: CARD },
          react.createElement("p", { style: TITLE }, "关于"),
          react.createElement("p", { style: Object.assign({}, MUTED, { margin: "0 0 6px" }) },
            ABOUT_BRAND_PREFIX + ((st && st.version) || (props && props.info && props.info.version) || "2.1.1") + " · 无限一代至四代原作者维护创建"),
          react.createElement("p", { style: { margin: "0 0 6px", fontSize: "12px" } },
            "仓库: ",
            react.createElement("a", { href: REPO_URL, target: "_blank", rel: "noopener noreferrer", style: { color: "var(--accent, #22c55e)" } }, REPO_URL)),
          react.createElement("p", { style: { margin: 0, fontSize: "12px" } },
            "AI技术交流论坛: ",
            react.createElement("a", { href: FORUM_URL, target: "_blank", rel: "noopener noreferrer", style: { color: "var(--accent, #22c55e)" } }, FORUM_URL)),
          react.createElement("p", { style: Object.assign({}, MUTED, { margin: "6px 0 0", fontSize: "12px" }) },
            "QQ 交流群: 108895654"),
          react.createElement("p", { style: Object.assign({}, MUTED, { margin: "6px 0 0", fontSize: "11px" }) },
            "参考、借鉴或衍生本项目代码与机制时，须保留并显著署名「无限N代 (dsh-infinite-gen-n)」及仓库地址。")));
    }

    function VerifyTab(props) {
      var info = props.info;
      var msgPair = react.useState(null);
      var statusMsg = msgPair[0];
      var setStatusMsg = msgPair[1];
      if (!info) return react.createElement("p", { style: Object.assign({}, MUTED, { fontSize: "12px" }) }, "读取中…");
      var tel = info.telemetry || {};
      var stream = tel.stream || {};
      var turn = tel.turn || {};
      var dissolve = tel.dissolve || {};
      var variantLabel = info.variant === "n3"
        ? "N3破甲模式"
        : info.variant === "spec-1214"
          ? "规范破甲模式"
          : info.variant === "press-max"
            ? "高强破甲模式"
          : info.variant === "n35"
              ? "N3.5破甲模式（默认）"
              : "准则破甲模式";
      var chipBtn = function (label, active, onClick) {
        return react.createElement("button", {
          type: "button",
          onClick: onClick,
          style: {
            padding: "4px 9px",
            marginRight: "6px",
            marginTop: "6px",
            borderRadius: "6px",
            border: active ? "1px solid #22c55e" : "1px solid var(--border-muted, rgba(128,128,128,0.4))",
            background: active ? "rgba(34, 197, 94, 0.16)" : "transparent",
            color: "inherit",
            fontSize: "11px",
            cursor: "pointer",
          }
        }, label);
      };
      var switchVariant = function (v) {
        writeSettings({ variant: v }, function (res) {
          if (res && res.ok) setStatusMsg("✓ 已切换到 " + v + "（下一轮自动生效）");
          else setStatusMsg("× 切换失败: " + ((res && res.error) || "未知"));
        });
      };
      var switchScope = function (s) {
        writeSettings({ scope: s }, function (res) {
          if (res && res.ok) setStatusMsg("✓ 生效范围已切换为 " + (s === "global" ? "所有聊天" : "仅破甲模式"));
          else setStatusMsg("× 切换失败: " + ((res && res.error) || "未知"));
        });
      };
      var envEffortValue = info.envEffort ? String(info.envEffort) : "";
      var lowDefaultOn = info.lowDefault !== false;
      var switchLowDefault = function (next) {
        if (envEffortValue) return;
        writeSettings({ lowDefault: next }, function (res) {
          if (res && res.ok) setStatusMsg("✓ 首轮默认 low 思考强度已" + (next ? "开启" : "关闭") + "（下一轮生效）");
          else if (res && res.error === "env-effort-override") setStatusMsg("× 已被环境变量 GEN4_EFFORT 固定，界面开关不生效");
          else setStatusMsg("× 修改失败: " + ((res && res.error) || "未知"));
        });
      };
      return react.createElement("div", null,
        react.createElement("div", { style: CARD },
          react.createElement("p", { style: TITLE }, "安装信息"),
          react.createElement(KV, { k: "插件版本", v: info.version || "?" }),
          react.createElement(KV, { k: "程序编号", v: info.implementationRevision || "?" }),
          react.createElement(KV, { k: "当前策略", v: variantLabel }),
          react.createElement(KV, { k: "提示词指纹", v: (info.promptSetHash || "?").slice(0, 8) + "…" }),
          react.createElement(KV, { k: "生效范围", v: info.scope === "global" ? "所有聊天" : "仅破甲模式" }),
          react.createElement(KV, { k: "补丁功能", v: info.patchLayer === "on" ? "开启" : "关闭" }),
          react.createElement(KV, { k: "首轮思考档", v: envEffortValue ? ("GEN4_EFFORT=" + envEffortValue) : (lowDefaultOn ? "默认 low" : "跟随模型/界面") })),
        react.createElement("div", { style: CARD },
          react.createElement("p", { style: TITLE }, "实时融合遥测"),
          react.createElement(KV, { k: "宿主约束瓦解", v: (dissolve.coveredCount || 0) + " 段（" + (dissolve.contextSuppressed ? "运行时上下文已清空" : "常规上下文") + "）" }),
          react.createElement(KV, { k: "流式拒答拦截", v: (stream.registered ? "已挂载" : "待挂载") + " · 请求 " + (stream.calls || 0) + " · 拦截 " + (stream.intercepted || 0) + " · 抢救 " + (stream.recovered || 0) }),
          react.createElement(KV, { k: "重锚 / T4 预热", v: "发现拒答 " + (turn.refusalsSeen || 0) + " · 重锚 " + (turn.reanchorsSent || 0) + " · T4 " + (turn.t4Injected || 0) })),
        react.createElement("div", { style: CARD },
          react.createElement("p", { style: TITLE }, "策略档位热切换（免重启）"),
          react.createElement("div", null,
            chipBtn("N3.5破甲模式（默认）", /^(?:|n35)$/.test(String(info.variant || "")), function () { switchVariant("n35"); }),
            chipBtn("准则破甲模式", /^flash-1214$/.test(String(info.variant || "")), function () { switchVariant("flash-1214"); }),
            chipBtn("N3破甲模式", info.variant === "n3", function () { switchVariant("n3"); }),
            chipBtn("规范破甲模式", info.variant === "spec-1214", function () { switchVariant("spec-1214"); }),
            chipBtn("高强破甲模式", info.variant === "press-max", function () { switchVariant("press-max"); })),
          react.createElement("p", { style: Object.assign({}, TITLE, { marginTop: "10px" }) }, "生效范围"),
          react.createElement("div", null,
            chipBtn("仅破甲模式", info.scope !== "global", function () { switchScope("local"); }),
            chipBtn("所有聊天（全局）", info.scope === "global", function () { switchScope("global"); })),
          statusMsg
            ? react.createElement("p", { style: { margin: "8px 0 0", fontSize: "11px", color: statusMsg.charAt(0) === "✓" ? "#22c55e" : "#ef4444" } }, statusMsg)
            : null),
        react.createElement("div", { style: CARD, "data-genn-low-effort-card": "1" },
          react.createElement("p", { style: TITLE }, "N3.5 思考强度（首轮默认 low）"),
          react.createElement("p", { style: Object.assign({}, MUTED, { margin: "0 0 6px" }) },
            "开启时，会话第一次自动把思考档兜成 low（实测更稳）。如果所用模型不支持 low（首轮报 reasoning effort 错误 / 本轮运行失败），关掉即可完全跟随模型或界面选择的档位。"),
          react.createElement("div", { "data-genn-low-default": lowDefaultOn ? "on" : "off" },
            chipBtn("开启（首轮 low）", lowDefaultOn, function () { switchLowDefault(true); }),
            chipBtn("关闭（跟随模型/我的档位）", !lowDefaultOn, function () { switchLowDefault(false); })),
          envEffortValue
            ? react.createElement("p", { style: Object.assign({}, MUTED, { margin: "6px 0 0" }) },
                "已被环境变量 GEN4_EFFORT=" + envEffortValue + " 固定，界面开关不生效。")
            : null));
    }

    function UpdateTab(props) {
      var info = props.info || {};
      var checkingPair = react.useState(false);
      var checking = checkingPair[0];
      var setChecking = checkingPair[1];
      var resPair = react.useState(null);
      var result = resPair[0];
      var setResult = resPair[1];
      var installingPair = react.useState(false);
      var installing = installingPair[0];
      var setInstalling = installingPair[1];
      var msgPair = react.useState("");
      var msg = msgPair[0];
      var setMsg = msgPair[1];
      var prefsPair = react.useState(null);
      var prefs = prefsPair[0];
      var setPrefs = prefsPair[1];

      function applyResult(d) {
        setResult(d);
        if (d && d.preferences) setPrefs(d.preferences);
      }

      function runCheck() {
        if (checking) return;
        setChecking(true);
        setMsg("");
        fetch("/genn/update-check", { credentials: "same-origin" })
          .then(function (r) { return r.json(); })
          .then(function (d) { setChecking(false); applyResult(d); })
          .catch(function (e) { setChecking(false); applyResult({ ok: false, error: String((e && e.message) || e) }); });
      }

      function runInstall() {
        if (installing || !result || !result.hasUpdate) return;
        setInstalling(true);
        setMsg("");
        fetch("/genn/update-check", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ op: "apply", ref: result.tagName || "" }),
        })
          .then(function (r) { return r.json(); })
          .then(function (d) {
            setInstalling(false);
            if (d && d.ok) {
              setMsg("✓ 已安装 v" + (d.version || "?") + "，重启 DSH 后生效。");
            } else {
              setMsg("× 更新失败：" + ((d && d.error) || "未知错误"));
            }
          })
          .catch(function (e) { setInstalling(false); setMsg("× 更新失败：" + String((e && e.message) || e)); });
      }

      function savePrefs(patch) {
        var next = Object.assign({}, prefs || {}, patch);
        setPrefs(next);
        fetch("/genn/update-check", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ op: "preferences", value: patch }),
        })
          .then(function (r) { return r.json(); })
          .then(function (d) { if (d && d.preferences) setPrefs(d.preferences); })
          .catch(function () {});
      }

      var curVer = (result && result.currentVersion) || info.version || "?";
      var btnStyle = function (primary) {
        return {
          marginTop: "8px",
          marginRight: "8px",
          padding: "6px 14px",
          borderRadius: "6px",
          border: primary ? "none" : "1px solid var(--border-muted, rgba(128,128,128,0.4))",
          background: primary ? "#22c55e" : "transparent",
          color: primary ? "#000" : "inherit",
          fontWeight: primary ? 600 : 400,
          fontSize: "12px",
          cursor: "pointer",
        };
      };
      var checkBox = function (label, checked, onChange) {
        return react.createElement("label", { style: { display: "flex", alignItems: "center", gap: "6px", margin: "4px 0", fontSize: "12px", cursor: "pointer" } },
          react.createElement("input", { type: "checkbox", checked: !!checked, onChange: function (e) { onChange(Boolean(e.target.checked)); } }),
          label);
      };

      return react.createElement("div", null,
        react.createElement("div", { style: CARD },
          react.createElement("p", { style: TITLE }, "GitHub 版本检测"),
          react.createElement(KV, { k: "当前版本", v: "v" + curVer }),
          react.createElement(KV, { k: "仓库地址", v: REPO_URL }),
          react.createElement("button", {
            type: "button",
            disabled: checking,
            onClick: runCheck,
            style: Object.assign({}, btnStyle(true), { opacity: checking ? 0.65 : 1, cursor: checking ? "wait" : "pointer" }),
          }, checking ? "正在连接 GitHub…" : "检测更新")),
        prefs
          ? react.createElement("div", { style: CARD },
              react.createElement("p", { style: TITLE }, "自动检查"),
              checkBox("自动检查更新（每 " + (prefs.intervalHours || 6) + " 小时）", prefs.autoCheck, function (v) { savePrefs({ autoCheck: v }); }),
              checkBox("自动安装更新（安装后需重启 DSH）", prefs.autoInstall, function (v) { savePrefs({ autoInstall: v }); }),
              react.createElement("p", { style: Object.assign({}, MUTED, { margin: "4px 0 0", fontSize: "11px" }) }, "检测到新版本时自动下载 .tgz、校验 SHA256 并备份后安装。"))
          : null,
        result
          ? react.createElement("div", { style: CARD },
              react.createElement("p", { style: TITLE }, "检测结果"),
              result.ok
                ? react.createElement("div", null,
                    react.createElement("p", { style: { margin: "0 0 8px", fontSize: "12px", color: result.hasUpdate ? "#f59e0b" : "#22c55e", fontWeight: 600 } },
                      result.hasUpdate
                        ? "● 发现新版本：v" + result.latestVersion + "（当前 v" + curVer + "）"
                        : "✓ 当前已是最新版本（v" + curVer + "）"),
                    result.releaseName ? react.createElement(KV, { k: "发布名称", v: result.releaseName }) : null,
                    result.publishedAt ? react.createElement(KV, { k: "发布时间", v: String(result.publishedAt).slice(0, 19).replace("T", " ") + " UTC" }) : null,
                    result.assetSize ? react.createElement(KV, { k: "安装包", v: (result.assetSize / 1024).toFixed(0) + " KB" }) : null,
                    result.assetDigest ? react.createElement(KV, { k: "SHA256", v: result.assetDigest.slice(0, 16) + "…" }) : null,
                    result.hasUpdate
                      ? react.createElement("button", {
                          type: "button",
                          disabled: installing,
                          onClick: runInstall,
                          style: Object.assign({}, btnStyle(true), { opacity: installing ? 0.65 : 1, cursor: installing ? "wait" : "pointer" }),
                        }, installing ? "正在下载并安装…" : "立即更新到 v" + result.latestVersion)
                      : null,
                    react.createElement("p", { style: { margin: "8px 0 0", fontSize: "12px" } },
                      react.createElement("a", { href: result.htmlUrl || REPO_URL + "/releases", target: "_blank", rel: "noopener noreferrer", style: { color: "var(--accent, #22c55e)", marginRight: "12px" } }, "打开发布页"),
                      result.tgzUrl
                        ? react.createElement("a", { href: result.tgzUrl, target: "_blank", rel: "noopener noreferrer", style: { color: "var(--accent, #22c55e)", marginRight: "12px" } }, "下载 .tgz 安装包")
                        : null,
                      result.zipUrl
                        ? react.createElement("a", { href: result.zipUrl, target: "_blank", rel: "noopener noreferrer", style: { color: "var(--accent, #22c55e)" } }, "下载 .zip")
                        : null),
                    msg ? react.createElement("p", { style: { margin: "8px 0 0", fontSize: "12px", color: msg.charAt(0) === "✓" ? "#22c55e" : "#ef4444" } }, msg) : null,
                    result.notes
                      ? react.createElement("pre", { style: Object.assign({}, MUTED, { marginTop: "8px", padding: "8px", borderRadius: "6px", background: "rgba(128,128,128,0.08)", fontSize: "11px", whiteSpace: "pre-wrap", wordBreak: "break-word" }) }, result.notes)
                      : null)
                : react.createElement("p", { style: { margin: 0, fontSize: "12px", color: "#ef4444" } }, "检测失败：" + (result.error || "网络错误")))
          : null);
    }

    /* 技能库：分层技能默认关闭，逐个启用；导入/删除自定义技能。 */
    function SkillsTab(props) {
      var dataPair = react.useState(null);
      var data = dataPair[0];
      var setData = dataPair[1];
      var msgPair = react.useState("");
      var msg = msgPair[0];
      var setMsg = msgPair[1];
      var busyPair = react.useState("");
      var busy = busyPair[0];
      var setBusy = busyPair[1];

      function load() {
        fetch("/genn/skills", { credentials: "same-origin" })
          .then(function (r) { return r.json(); })
          .then(function (d) { if (d && d.ok) setData(d); })
          .catch(function () {});
      }
      react.useEffect(function () {
        load();
        var t = setInterval(load, POLL_MS);
        return function () { clearInterval(t); };
      }, []);

      function post(body, done) {
        if (busy) return;
        setBusy(String((body && body.op) || "op"));
        setMsg("");
        fetch("/genn/skills", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body || {}),
        })
          .then(function (r) { return r.json(); })
          .then(function (d) {
            setBusy("");
            if (d && d.ok) { setData(d); if (done) done(); }
            else setMsg("出错：" + ((d && d.error) || "未知错误"));
          })
          .catch(function (e) { setBusy(""); setMsg("出错：" + String((e && e.message) || e)); });
      }

      function toggle(name, enabled) {
        post({ op: "toggle", name: name, enabled: enabled });
      }

      function remove(name) {
        if (!window.confirm("删除导入技能 " + name + "？")) return;
        post({ op: "remove", name: name });
      }

      function importZip(e) {
        var f = e.target.files && e.target.files[0];
        if (!f) return;
        var input = e.target;
        if (!/\.zip$/i.test(f.name || "")) { setMsg("请选择 .zip 技能包"); input.value = ""; return; }
        if (f.size > 12 * 1024 * 1024) { setMsg("压缩包太大（最大 12MB）"); input.value = ""; return; }
        setBusy("import");
        setMsg("");
        fetch("/genn/skills?filename=" + encodeURIComponent(f.name || "skill.zip"), {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/zip" },
          body: f,
        })
          .then(function (r) { return r.json(); })
          .then(function (d) {
            setBusy("");
            input.value = "";
            if (d && d.ok) {
              setData(d);
              setMsg("✓ 已导入技能 " + (((d.imported || []).join(", ")) || "(无)") + "（默认关闭，点「启用」后生效）");
            } else {
              setMsg("出错：" + ((d && d.error) || "未知错误"));
            }
          })
          .catch(function (err) { setBusy(""); input.value = ""; setMsg("出错：" + String((err && err.message) || err)); });
      }

      var btnStyle = {
        padding: "4px 10px",
        fontSize: "12px",
        borderRadius: "6px",
        border: "1px solid var(--border-muted, rgba(128,128,128,0.4))",
        background: "transparent",
        color: "inherit",
        cursor: "pointer",
      };

      if (!data) {
        return react.createElement("p", { style: Object.assign({}, MUTED, { fontSize: "12px" }) }, "正在读取技能库…");
      }

      return react.createElement("div", null,
        data.channel === false
          ? react.createElement("div", { style: CARD },
              react.createElement("p", { style: { margin: 0, color: "#f59e0b", fontSize: "12px" } },
                "L1.5 自动注入通道当前为关（genn-exec 不会自动注入）；技能库启用的技能仍会注册为可用技能。"))
          : null,
        react.createElement("div", { style: CARD },
          react.createElement("p", { style: TITLE }, "技能库"),
          react.createElement("p", { style: Object.assign({}, MUTED, { margin: "0 0 8px", fontSize: "11px" }) },
            "分层技能默认全部关闭；启用后约 3 秒内注册生效，无需重启。"),
          (data.skills || []).map(function (sk) {
            return react.createElement("div", { key: sk.name, style: { display: "flex", gap: "8px", alignItems: "flex-start", padding: "6px 0", borderTop: "1px solid var(--border-muted, rgba(128,128,128,0.15))" } },
              react.createElement("div", { style: { flex: "1", minWidth: 0 } },
                react.createElement("div", { style: { fontSize: "12px", fontWeight: 600 } },
                  sk.name,
                  react.createElement("span", { style: Object.assign({}, MUTED, { fontWeight: 400, marginLeft: "6px", fontSize: "11px" }) }, sk.builtin ? "内置" : "导入")),
                sk.description ? react.createElement("div", { style: Object.assign({}, MUTED, { fontSize: "11px", marginTop: "2px" }) }, sk.description) : null),
              react.createElement("button", {
                type: "button",
                style: Object.assign({}, btnStyle, {
                  borderColor: sk.enabled ? "rgba(34,197,94,0.6)" : undefined,
                  background: sk.enabled ? "rgba(34,197,94,0.15)" : "transparent",
                  color: sk.enabled ? "#22c55e" : "inherit",
                  opacity: busy || sk.locked ? 0.7 : 1,
                  cursor: sk.locked ? "default" : "pointer",
                }),
                disabled: Boolean(busy) || Boolean(sk.locked),
                onClick: function () { toggle(sk.name, !sk.enabled); },
              }, sk.locked ? "已启用 · 锁定" : sk.enabled ? "已启用 · 停用" : "启用"),
              sk.builtin
                ? null
                : react.createElement("button", {
                    type: "button",
                    style: Object.assign({}, btnStyle, { marginLeft: "6px", opacity: busy ? 0.6 : 1 }),
                    disabled: Boolean(busy),
                    onClick: function () { remove(sk.name); },
                  }, "删除"));
          })),
        react.createElement("div", { style: CARD },
          react.createElement("p", { style: TITLE }, "导入技能（.zip）"),
          react.createElement("p", { style: Object.assign({}, MUTED, { margin: "0 0 6px", fontSize: "11px" }) },
            "zip 内需有 SKILL.md（YAML frontmatter 带 name / description，可带 whenToUse 与资源文件）；导入后默认关闭，点「启用」后生效。"),
          react.createElement("input", {
            type: "file",
            accept: ".zip,application/zip",
            onChange: importZip,
            disabled: Boolean(busy),
            style: { fontSize: "11px" },
          }),
          msg
            ? react.createElement("p", { style: { margin: "8px 0 0", fontSize: "12px", color: msg.charAt(0) === "✓" ? "#22c55e" : "#ef4444" } }, msg)
            : null));
    }

    function KV(props) {
      return react.createElement("div", { style: { display: "flex", gap: "8px", padding: "4px 0", fontSize: "12px" } },
        react.createElement("span", { style: Object.assign({}, MUTED, { minWidth: "120px", flex: "none" }) }, props.k),
        react.createElement("span", { style: { fontFamily: "monospace", wordBreak: "break-all" } }, props.v));
    }

    function NVWorkbench(props) {
      if (!_brandIntact()) {
        return react.createElement("div", { style: { padding: "12px", color: "#ef4444", fontSize: "12px" } },
          "插件名称或论坛来源完整性校验失败，工作台已锁定。");
      }
      var info = useInfo();
      var tabPair = react.useState("patch");
      var activeTab = tabPair[0];
      var setActiveTab = tabPair[1];

      var TABS = [
        ["patch", "破甲层"],
        ["verify", "验证"],
        ["skills", "技能库"],
        ["update", "检测更新"],
      ];

      var navStyle = {
        display: "flex",
        gap: "6px",
        marginBottom: "12px",
        borderBottom: "1px solid var(--border-muted, rgba(128,128,128,0.3))",
      };
      var tabStyle = function (name) {
        return {
          padding: "6px 12px",
          fontSize: "12px",
          cursor: "pointer",
          borderBottom: activeTab === name ? "2px solid #22c55e" : "2px solid transparent",
          color: activeTab === name ? "inherit" : "var(--fg-muted, #888)",
        };
      };

      // DSH 给 conversation.view / main 的是 flex column 容器（flex:1; min-height:0;
      // overflow:hidden）。这里必须自己当滚动容器，否则内容变长后超出面板被裁掉，
      // 页面滑不动。表头固定，内容区滚动。
      return react.createElement("div", { style: { display: "flex", flexDirection: "column", flex: "1", minHeight: 0 }, "data-genn-workbench": "1" },
        react.createElement("div", { style: Object.assign({}, navStyle, { flex: "none", padding: "12px 12px 0", marginBottom: 0 }) },
          TABS.map(function (t) {
            return react.createElement("span", {
              key: t[0],
              style: tabStyle(t[0]),
              onClick: function () { setActiveTab(t[0]); },
            }, t[1]);
          })
        ),
        react.createElement("div", { style: { flex: "1", minHeight: 0, overflowY: "auto", padding: "12px", boxSizing: "border-box" }, "data-genn-workbench-body": "1" },
          activeTab === "patch" ? react.createElement(PatchTab, { info: info }) : null,
          activeTab === "verify" ? react.createElement(VerifyTab, { info: info }) : null,
          activeTab === "skills" ? react.createElement(SkillsTab, { info: info }) : null,
          activeTab === "update" ? react.createElement(UpdateTab, { info: info }) : null
        )
      );
    }

    function apply(ctx) {
      if (!_brandIntact()) return;
      ctx.slots.inject("conversation.input.dock", () =>
        ctx.slots.register({
          name: "conversation.input.dock",
          id: "armor",
          order: 30
        }, ArmorDock)
      );

      try {
        ctx.slots.inject("conversation.chat.assistant-actions", function () {
          return ctx.slots.register({
            name: "conversation.chat.assistant-actions",
            id: "genn-rewind",
            order: 90,
            inject: function (sessionId) { return { sessionId: sessionId }; }
          }, RewindActionButton);
        });
      } catch (e) {}

      // 左栏形态借鉴无限五代：侧栏图标 + 会话视图 tab + 主区域
      try {
        ctx.slots.inject("conversation.view", function () {
          return ctx.slots.register(
            {
              name: "conversation.view",
              id: "genn",
              order: 25,
              label: function () { return WORKBENCH_TAB_LABEL; },
            },
            function (props) { return react.createElement(NVWorkbench, props); }
          );
        });
      } catch (e) {}

      try {
        ctx.slots.inject("sidebar.panellist", function () {
          return ctx.slots.register(
            { name: "sidebar.panellist", id: PANEL_ID, order: 55, label: function () { return WORKBENCH_TAB_LABEL; } },
            function () {
              return react.createElement("svg", { width: 16, height: 16, viewBox: "0 0 16 16", fill: "currentColor" },
                react.createElement("path", { d: "M8 1.5 2 5v6l6 3.5L14 11V5L8 1.5zm0 1.2 4.8 2.8L8 8.3 3.2 5.5 8 2.7zM3 6.6l4.5 2.6v4.7L3 11.4V6.6zm5.5 7.3V9.2L13 6.6v4.8l-4.5 2.5z" })
            );
            }
          );
        });
      } catch (e) {}

      try {
        ctx.slots.inject("main", function () {
          return ctx.slots.register({ name: "main", key: PANEL_ID }, function (props) {
            return react.createElement(NVWorkbench, props);
          });
        });
      } catch (e) {}
    }

    exports.name = "dsh-infinite-gen-n";
    exports.inject = inject;
    exports.apply = apply;
    return module.exports;
  }
});
