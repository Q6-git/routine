// End-to-end tests for habit-tracker/index.html with an in-memory stand-in for the artifact db.
// Run: node habit-tracker/tests/e2e.js   (needs playwright + chromium, preinstalled in Claude cloud sessions)
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..");
const PAGE = fs.readFileSync(path.join(ROOT, "habit-tracker/index.html"), "utf8");
const HTML = '<!doctype html><html><head><meta charset=utf8><meta name=viewport content="width=device-width,initial-scale=1"></head><body>' + PAGE + "</body></html>";
const SESSIONS = JSON.parse(fs.readFileSync(path.join(ROOT, "pt/migration/sessions.json"), "utf8"));

const results = [];
const ok = (name, cond, detail) => { results.push({ name, pass: !!cond, detail }); console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  → " + detail : ""}`); };

// Injected before page scripts: fixed clock + fake db with live snapshots and a switch to simulate lost signal.
function harness({ now, sessions, seed, offline }) {
  const RealDate = Date; let fixed = new RealDate(now).getTime();
  window.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [fixed])); } static now() { return fixed; } };
  window.__setNow = (s) => { fixed = new RealDate(s).getTime(); };
  const store = JSON.parse(localStorage.getItem("__store") || "null") || {
    "config/main": { startDate: "2026-11-05", soberSince: "2026-11-03", ifThen: "0.00 한 캔 마신다" },
    "days/2026-11-03": { nodrink: true, habits: {} }, "days/2026-11-04": { nodrink: true, habits: {} }, ...seed,
  };
  if (!localStorage.getItem("__store")) for (const s of sessions) store["sessions/" + s.doc_id] = s.data;
  const persist = () => localStorage.setItem("__store", JSON.stringify(store));
  persist();
  window.__store = store; window.__writes = []; window.__offline = !!offline;
  const docL = {}, colL = {};
  const snapDoc = (p) => ({ id: p.split("/").pop(), exists: p in store, data: () => store[p] && JSON.parse(JSON.stringify(store[p])), metadata: { fromCache: false, hasPendingWrites: false } });
  const fire = (p) => {
    const c = p.split("/")[0];
    (docL[p] || []).forEach((n) => setTimeout(() => n(snapDoc(p)), 5));
    (colL[c] || []).forEach((n) => setTimeout(() => n({ docs: Object.keys(store).filter((k) => k.startsWith(c + "/")).map(snapDoc), metadata: { fromCache: false } }), 5));
  };
  const db = {
    doc: (p) => ({
      onSnapshot(n) { (docL[p] = docL[p] || []).push(n); setTimeout(() => n(snapDoc(p)), 10); return () => {}; },
      set: async (b) => { if (window.__offline) throw { code: "unavailable", message: "offline" }; store[p] = JSON.parse(JSON.stringify(b)); persist(); window.__writes.push(p); fire(p); },
      delete: async () => { if (window.__offline) throw { code: "unavailable", message: "offline" }; delete store[p]; persist(); window.__writes.push("DEL " + p); fire(p); },
    }),
    collection: (c) => ({ onSnapshot(n) { (colL[c] = colL[c] || []).push(n); setTimeout(() => n({ docs: Object.keys(store).filter((k) => k.startsWith(c + "/")).map(snapDoc), metadata: { fromCache: false } }), 10); return () => {}; } }),
  };
  window.claude = { use: async (n) => (n === "db" ? db : null) };
}

async function open(browser, opts = {}) {
  const ctx = opts.ctx || await browser.newContext({ viewport: { width: opts.width || 390, height: 900 }, colorScheme: opts.scheme || "light" });
  const p = await ctx.newPage();
  p.errors = [];
  p.on("pageerror", (e) => p.errors.push(e.message));
  await p.addInitScript(harness, { now: opts.now || "2026-11-06T10:00:00", sessions: SESSIONS, seed: opts.seed || {}, offline: opts.offline });
  await p.route("https://app.test/", (r) => r.fulfill({ contentType: "text/html", body: HTML }));
  await p.route("https://fonts.googleapis.com/**", (r) => r.fulfill({ contentType: "text/css", body: "" }));
  await p.goto("https://app.test/" + (opts.hash || ""));
  await p.waitForTimeout(300);
  return p;
}
const settle = (p, ms = 900) => p.waitForTimeout(ms);
const store = (p, key) => p.evaluate((k) => window.__store[k], key);

(async () => {
  const browser = await chromium.launch();

  // ---------- 1. suggestion logic over the whole imported history ----------
  {
    const p = await open(browser, { hash: "#workout" });
    const out = await p.evaluate(() => {
      const bad = [], rows = [];
      const keys = Object.keys(sessions).sort();
      for (const k of keys) for (const e of sessions[k].entries || []) {
        const ex = exInfo(e.ex), s = suggest(e.ex, k, "ok");
        const lp = lastPerf(e.ex, k);
        const problems = [];
        if (!s.why) problems.push("no reason");
        if (s.r != null && (!Number.isInteger(s.r) || s.r <= 0)) problems.push("reps " + s.r);
        if (ex.unit === "kg" && lp) {
          if (s.w == null || Number.isNaN(s.w)) problems.push("weight missing");
          else {
            const top0 = Math.max(...lp.sets.map((x) => x.w || 0));
            if (s.w !== top0 && s.w !== ex.max && Math.abs(s.w / ex.step - Math.round(s.w / ex.step)) > 1e-9) problems.push(`weight ${s.w} not a multiple of ${ex.step}`);
            if (ex.max && s.w > ex.max) problems.push(`over cap ${s.w}>${ex.max}`);
            const top = Math.max(...lp.sets.map((x) => x.w || 0));
            const maxReps = Math.max(...lp.sets.map((x) => x.r));
            if (s.w > top * 1.10 + 1e-9 && maxReps < ex.range[1] + 3) problems.push(`jump ${top}→${s.w} > 10% before reps were built up`);
            if (s.w <= 0) problems.push("non-positive weight");
          }
        }
        if (problems.length) bad.push(`${k} ${e.ex}: ${problems.join("; ")} (${s.why})`);
        rows.push(`${k} ${e.ex} → ${s.w ?? "-"}×${s.r} · ${s.why}`);
      }
      return { bad, n: rows.length, sample: rows.filter((r) => r.startsWith("2026-08-31 chest") || r.startsWith("2026-09-07 chest") || r.startsWith("2026-10-07 chest") || r.startsWith("2026-09-10 row")) };
    });
    ok(`suggestions are valid for all ${out.n} imported exercise entries`, out.bad.length === 0, out.bad.slice(0, 5).join(" | "));
    console.log("      sample:", out.sample.join("\n              "));
    const spot = await p.evaluate(() => ({
      afterFail: suggest("chest_press", "2026-09-01", "ok"),      // 8/31: 90×12,12,12,11,7 (no RIR) → reps fell → not an increase
      after97: suggest("chest_press", "2026-09-08", "ok"),        // 9/7: 110 top, two 0s → decrease, capped at 90
      fri: suggest("chest_press", "2026-11-06", "ok"),
      pull: suggest("pulldown", "2026-11-06", "ok"),
      rear: suggest("rear_delt", "2026-11-06", "ok"),
      rdl: suggest("rdl", "2026-11-12", "ok"),
      sore: suggest("pulldown", "2026-11-06", "sore"),
      ext: suggest("leg_ext", "2026-09-02", "ok"),                // 9/1: 47×12(0) ×4 → decrease
      squat: suggest("bw_squat", "2026-10-07", "ok"),
    }));
    ok("8/31 failed chest press sets (11, 7 reps) are not read as 'easy'", !/증량/.test(spot.afterFail.why), JSON.stringify(spot.afterFail));
    ok("9/7 chest press with two 0s → decrease and shoulder cap 90", spot.after97.w <= 90 && /감량|상한/.test(spot.after97.why), JSON.stringify(spot.after97));
    ok("Friday chest press stays at 90 × 12", spot.fri.w === 90 && spot.fri.r === 12, JSON.stringify(spot.fri));
    ok("Friday pull down 115 × 12", spot.pull.w === 115 && spot.pull.r === 12, JSON.stringify(spot.pull));
    ok("rear delt restarts at 25 after 58 days", spot.rear.w === 25, JSON.stringify(spot.rear));
    ok("RDL restarts at 15 after 27 days", spot.rdl.w === 15, JSON.stringify(spot.rdl));
    ok("'sore' condition holds the weight", spot.sore.w === 110, JSON.stringify(spot.sore));
    ok("leg extension 47 with all sets 0 → decrease", spot.ext.w < 47, JSON.stringify(spot.ext));
    ok("bodyweight squat suggestion adds reps", spot.squat.r > 45 || /유지/.test(spot.squat.why), JSON.stringify(spot.squat));
    ok("no page errors (suggestions)", p.errors.length === 0, p.errors.join(" | "));
    await p.close();
  }

  // ---------- 2. date boundary at 04:00 ----------
  {
    const p = await open(browser, { now: "2026-11-06T03:30:00" });
    const a = await p.textContent("#dateLabel");
    await p.evaluate(() => window.__setNow("2026-11-06T04:10:00"));
    await p.click("#prevBtn"); await p.click("#todayBtn");
    const b = await p.textContent("#dateLabel");
    ok("03:30 opens the previous day (11/5)", a.includes("11월 5일"), a);
    ok("after 04:00 'today' is 11/6", b.includes("11월 6일"), b);
    await p.close();
  }

  // ---------- 3. habit check-in saves and survives reload ----------
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 900 } });
    let p = await open(browser, { ctx, seed: { "days/2026-11-05": { nodrink: true, habits: {} } } });
    ok("checklist comes before the drink strip", await p.evaluate(() => !!($("checklist").compareDocumentPosition($("strip")) & Node.DOCUMENT_POSITION_FOLLOWING)));
    ok("sober counter shows day 4 on 11/6", (await p.textContent("#soberCount")) === "4", await p.textContent("#soberCount"));
    await p.click("#h-read"); await settle(p);
    ok("tapping 독서 writes days/2026-11-06", (await store(p, "days/2026-11-06"))?.habits?.read === true);
    ok("both review boxes are visible", (await p.isVisible("#regret")) && (await p.isVisible("#improve")));
    await p.type("#improve", "12시·15시에만 확인", { delay: 15 });
    await settle(p);
    const focused = await p.evaluate(() => document.activeElement && document.activeElement.id);
    ok("typing the review keeps focus in the box", focused === "improve", focused);
    const d = await store(p, "days/2026-11-06");
    ok("review text saved", d && d.improve === "12시·15시에만 확인", JSON.stringify(d));
    ok("회고 1줄 auto-checks with just the one line", (await p.getAttribute("#checklist .row.drink >> nth=1", "aria-checked")) === "true");
    await p.click("#drink-no"); await settle(p, 200);
    await p.click("text=주가"); await settle(p);
    const d2 = await store(p, "days/2026-11-06");
    ok("drinking day stores cause", d2.nodrink === false && d2.cause === "주가", JSON.stringify(d2));
    ok("sober counter resets after a drinking day", (await p.textContent("#soberCount")) === "0");
    await p.click("#drink-no"); await settle(p, 200); await p.click("#drink-ok"); await settle(p);
    ok("undoing the drink restores the count", (await p.textContent("#soberCount")) === "4", await p.textContent("#soberCount"));
    await p.close();
    p = await ctx.newPage(); p.errors = [];
    await p.addInitScript(harness, { now: "2026-11-06T22:00:00", sessions: SESSIONS, seed: {} });
    await p.route("https://app.test/", (r) => r.fulfill({ contentType: "text/html", body: HTML }));
    await p.route("https://fonts.googleapis.com/**", (r) => r.fulfill({ contentType: "text/css", body: "" }));
    await p.goto("https://app.test/"); await settle(p, 400);
    ok("after reload the 독서 box is still checked", (await p.getAttribute("#h-read", "aria-checked")) === "true");
    ok("after reload the review text is back", (await p.inputValue("#improve")) === "12시·15시에만 확인");
    await ctx.close();
  }

  // ---------- 3b. an unrecorded past day counts as drinking ----------
  {
    const p = await open(browser, { now: "2026-11-07T22:00:00", seed: { "days/2026-11-05": { nodrink: true, habits: {} } } });
    ok("11/6 left blank → counter restarts at 11/7 (day 1)", (await p.textContent("#soberCount")) === "1", await p.textContent("#soberCount"));
    ok("today unrecorded is not counted as drinking yet", (await p.textContent("#soberToday")) === "오늘 기록 전", await p.textContent("#soberToday"));
    await p.click("#prevBtn"); await settle(p, 200);
    ok("blank past day explains it counts as drinking", await p.isVisible("text=기록 없음 → 마신 날로 셈"));
    await p.click("#drink-ok"); await settle(p);
    ok("marking 11/6 as kept restores day 5", (await p.textContent("#soberCount")) === "5", await p.textContent("#soberCount"));
    await p.click("#todayBtn"); await settle(p, 200);
    ok("yesterday recorded → no missing-record banner", !(await p.isVisible("#gotoYesterday")));
    ok("no page errors (drink rule)", p.errors.length === 0, p.errors.join(" | "));
    await p.close();
  }


  // ---------- 3c. yesterday banner, energy, 4-week figure ----------
  {
    const p = await open(browser, { now: "2026-11-07T22:00:00", seed: { "days/2026-11-05": { nodrink: true, habits: {} } } });
    ok("yesterday without a drink record shows a banner", await p.isVisible("#gotoYesterday"));
    await p.click("#gotoYesterday"); await settle(p, 200);
    ok("banner button opens yesterday", (await p.textContent("#dateLabel")).includes("11월 6일"));
    await p.click("#todayBtn"); await settle(p, 200);
    await p.click("#energy-4"); await settle(p);
    ok("energy 1~5 saved on the day", (await store(p, "days/2026-11-07"))?.energy === 4);
    ok("energy does not change the box score", await p.evaluate(() => score("2026-11-07")) === 0);
    const cp = await p.textContent("#checkpoint");
    ok("8-week panel shows recent rate and check-in days", /최근 2일 · 달성률 \d+% · 체크인한 날 1\/2/.test(cp), cp);
    ok("no page errors (energy)", p.errors.length === 0, p.errors.join(" | "));
    await p.close();
  }

  // ---------- 3d. blank days, late data, early reorder, mis-tapped workout ----------
  {
    const p = await open(browser, { now: "2026-11-10T22:00:00", seed: { "config/exercises": { overrides: { leg_press: { step: 10, max: null } }, order: { lower: ["leg_ext"] } } } });
    const cp = await p.textContent("#checkpoint");
    await p.click("#prevBtn"); await settle(p, 200);
    ok("just opening a blank day is not a check-in", cp.includes("0/5") && (await p.textContent("#checkpoint")) === cp, await p.textContent("#checkpoint"));
    await p.click("#todayBtn");
    await p.evaluate(() => { daysSeen = false; renderHabits(); });
    ok("before records arrive no drinking day is claimed", (await p.textContent("#soberCount")) === "—" && (await p.$$("#strip .missing")).length === 0);
    await p.evaluate(() => { daysSeen = true; exCfgSeen = false; location.hash = "#workout"; startSession("upper"); moveEntry(0, 1); }); await settle(p);
    ok("reordering before settings arrive keeps saved settings", (await store(p, "config/exercises"))?.overrides?.leg_press?.step === 10);
    await p.click("#repick"); await settle(p);
    ok("a mis-tapped workout can be re-picked", (await p.isVisible("#pick-golf")) && (await store(p, "sessions/2026-11-10")) === undefined);
    await p.click("#pick-home_upper"); await settle(p, 200);
    await p.click(".ex >> nth=0 >> .set:not(.hdr) >> nth=0 >> .done"); await settle(p, 200);
    ok("re-pick disappears once a set is done", !(await p.isVisible("#repick")));
    ok("no page errors (3d)", p.errors.length === 0, p.errors.join(" | "));
    await p.close();
  }

  // ---------- 4. workout session flow + habit link ----------
  {
    const p = await open(browser, { hash: "#workout" });
    await p.click(".pick.today"); await settle(p, 300);
    const names = await p.$$eval(".ex .ex-name", (els) => els.map((e) => e.textContent));
    ok("Friday template lists upper-body exercises", names[0].startsWith("체스트 프레스") && names.includes("밴드 페이스풀"), names.join(", "));
    const w0 = await p.inputValue(".ex >> nth=0 >> .set:not(.hdr) >> nth=0 >> input >> nth=0");
    ok("first set is prefilled with the suggestion (90)", w0 === "90", w0);
    await p.click(".ex >> nth=0 >> .set:not(.hdr) >> nth=0 >> .done"); await settle(p, 200);
    await p.click(".ex >> nth=0 >> .set:not(.hdr) >> nth=3 >> .rir button.z"); await settle(p, 200);
    await p.click(".ex >> nth=0 >> text=+ 세트"); await settle(p, 200);
    const nSets = await p.$$eval(".ex >> nth=0 >> .set:not(.hdr)", (e) => e.length).catch(() => null);
    const cnt = await p.locator(".ex").nth(0).locator(".set:not(.hdr)").count();
    ok("'+ 세트' copies the previous set", cnt === 5, String(cnt ?? nSets));
    await p.locator(".ex").nth(1).locator(".set:not(.hdr)").nth(0).locator("input").nth(0).fill("120");
    await settle(p);
    const s = await store(p, "sessions/2026-11-06");
    ok("session saved with condition ok", s && s.condition === "ok" && s.plan === "upper", JSON.stringify(s && { c: s.condition, p: s.plan }));
    ok("ticked set stored as done", s.entries[0].sets[0].done === true);
    ok("RIR 0 tap marks the set done with rir '0'", s.entries[0].sets[3].done === true && s.entries[0].sets[3].rir === "0");
    ok("typed weight stored", s.entries[1].sets[0].w === 120, JSON.stringify(s.entries[1].sets[0]));
    await p.selectOption("#addEx", "arm_curl"); await settle(p, 300);
    ok("adding an exercise appends it", (await p.$$eval(".ex .ex-name", (e) => e.map((x) => x.textContent))).includes("암 컬"));
    await p.locator(".ex").filter({ hasText: "암 컬" }).locator("text=종목 빼기").click(); await settle(p, 300);
    ok("removing an exercise works", !(await p.$$eval(".ex .ex-name", (e) => e.map((x) => x.textContent))).includes("암 컬"));
    await p.click("#tabHabits"); await settle(p, 200);
    ok("운동 habit auto-checks from the session", (await p.getAttribute("#h-walk", "aria-checked")) === "true");
    await p.click("#tabWorkout");
    await p.click("text=이 날 기록 지우기"); await p.click(".confirm >> text=지우기"); await settle(p);
    ok("deleting the day removes the session doc", (await store(p, "sessions/2026-11-06")) === undefined);
    ok("after delete the start buttons are back", await p.isVisible(".pick.today"));
    ok("no page errors (workout)", p.errors.length === 0, p.errors.join(" | "));
    await p.close();
  }

  // ---------- 5. five big workout choices, no shoulder question ----------
  {
    const p = await open(browser, { hash: "#workout" });
    const picks = await p.$$eval(".pick .pn", (e) => e.map((x) => x.textContent));
    ok("five choices in order: 골프, 홈트 상체, 홈트 하체, 헬스장 상체, 헬스장 하체", picks.join(",") === "골프,홈트 상체,홈트 하체,헬스장 상체,헬스장 하체", picks.join(","));
    ok("Friday highlights 헬스장 상체 as today's plan", (await p.textContent(".pick.today .pn")) === "헬스장 상체");
    ok("no shoulder-condition question", !(await p.isVisible("text=어깨 컨디션")) && (await p.$("#start-sore")) === null);
    await p.click("#pick-home_lower"); await settle(p);
    const s = await store(p, "sessions/2026-11-06");
    ok("tapping a choice starts that session right away", s && s.plan === "home_lower" && s.condition === "ok" && !s.short, JSON.stringify(s && { plan: s.plan, condition: s.condition }));
    await p.close();
    const g = await open(browser, { hash: "#workout", now: "2026-11-11T20:00:00" });
    await g.click("#pick-golf"); await settle(g, 200);
    ok("golf card has no shoulder pain question", !(await g.isVisible("text=어깨가 아팠나요")));
    await g.close();
  }

  // ---------- 5b. reorder exercises, remembered per plan ----------
  {
    const p = await open(browser, { hash: "#workout" });
    await p.click(".pick.today"); await settle(p, 200);
    const before = await p.$$eval(".ex .ex-name", (e) => e.map((x) => x.textContent));
    ok("first exercise cannot move up", await p.isDisabled(".ex >> nth=0 >> [aria-label$='위로']"));
    await p.click(".ex >> nth=0 >> [aria-label$='아래로']"); await settle(p);
    const after = await p.$$eval(".ex .ex-name", (e) => e.map((x) => x.textContent));
    ok("moving down swaps the first two exercises", after[0] === before[1] && after[1] === before[0], after.join(", "));
    const cfg = await store(p, "config/exercises");
    ok("order is remembered for the upper plan", cfg && cfg.order && cfg.order.upper && cfg.order.upper[1] === "chest_press", JSON.stringify(cfg));
    const again = await p.evaluate(() => { startSession("upper", "ok"); return sess.entries.map((e) => e.ex); });
    ok("a new upper session starts in the saved order", again[0] === "pulldown" && again[1] === "chest_press", again.join(","));
    ok("leg day warm-up allows a light run", await p.evaluate(() => PLANS.lower.warm[0].startsWith("러닝 또는 사이클")));
    ok("no page errors (reorder)", p.errors.length === 0, p.errors.join(" | "));
    await p.close();
  }

  // ---------- 6. golf day + Sunday rest ----------
  {
    let p = await open(browser, { hash: "#workout", now: "2026-11-11T20:00:00" });
    await p.click(".pick.today"); await settle(p, 200);
    await p.fill("#golf-balls", "120"); await settle(p, 200);
    await p.click(".golf .done"); await settle(p);
    const g = (await store(p, "sessions/2026-11-11")).golf;
    ok("golf stores balls and done", g.balls === 120 && g.done, JSON.stringify(g));
    ok("over 100 balls shows a warning", await p.isVisible("text=100개를 넘었어요"));
    await p.close();
    p = await open(browser, { now: "2026-11-08T22:00:00" });
    ok("Sunday: 운동 auto-complete as rest day", (await p.getAttribute("#h-walk", "aria-checked")) === "true");
    ok("Sunday: weekly shoulder check is gone", (await p.$("#shoulderPanel")) === null && !(await p.isVisible("text=주간 어깨 점검")));
    await p.close();
  }

  // ---------- 7. lost signal: keep on device, upload later ----------
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 900 } });
    const p = await open(browser, { ctx, hash: "#workout", offline: true });
    await p.click(".pick.today"); await settle(p, 1200);
    const st = await p.textContent("#status");
    ok("offline write shows a kept-on-device message", /보관|못 올렸/.test(st), st);
    ok("nothing reached the store while offline", (await store(p, "sessions/2026-11-06")) === undefined);
    const kept = await p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("pending:")));
    ok("pending session kept in local storage", kept.includes("pending:sessions/2026-11-06"), kept.join(","));
    await p.evaluate(() => { window.__offline = false; });
    await p.click(".ex >> nth=0 >> .set:not(.hdr) >> nth=0 >> .done"); await settle(p, 1200);
    ok("next tap after signal returns uploads the session", (await store(p, "sessions/2026-11-06"))?.entries?.[0]?.sets?.[0]?.done === true);
    const left = await p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("pending:")));
    ok("local copy cleared after upload", left.length === 0, left.join(","));
    await ctx.close();
  }
  {
    // reopen after an offline session: pending copy uploads on load
    const ctx = await browser.newContext({ viewport: { width: 390, height: 900 } });
    let p = await open(browser, { ctx, hash: "#workout", offline: true });
    await p.click(".pick.today"); await settle(p, 1200);
    await p.close();
    p = await ctx.newPage(); p.errors = [];
    await p.addInitScript(harness, { now: "2026-11-06T12:00:00", sessions: SESSIONS, seed: {}, offline: false });
    await p.route("https://app.test/", (r) => r.fulfill({ contentType: "text/html", body: HTML }));
    await p.route("https://fonts.googleapis.com/**", (r) => r.fulfill({ contentType: "text/css", body: "" }));
    await p.goto("https://app.test/#workout"); await settle(p, 1200);
    ok("reopening uploads the session saved while offline", (await store(p, "sessions/2026-11-06"))?.plan === "upper");
    ok("reopened page shows the session, not the start buttons", !(await p.isVisible(".pick.today")));
    await ctx.close();
  }

  // ---------- 8. layout at narrow width, both themes ----------
  for (const scheme of ["light", "dark"]) for (const hash of ["#habits", "#workout"]) {
    const p = await open(browser, { width: 360, scheme, hash });
    if (hash === "#workout") { await p.click(".pick.today"); await settle(p, 300); }
    const w = await p.evaluate(() => document.documentElement.scrollWidth);
    ok(`no sideways scroll at 360px (${scheme} ${hash})`, w <= 360, String(w));
    const clipped = await p.evaluate(() => [...document.querySelectorAll(".set:not(.hdr) input")].filter((i) => i.value && i.scrollWidth > i.clientWidth + 1).length);
    ok(`set numbers fit their boxes (${scheme} ${hash})`, clipped === 0, String(clipped));
    if (hash === "#workout") await p.screenshot({ path: path.join(__dirname, `shot-${scheme}-360.png`), fullPage: false });
    await p.close();
  }

  await browser.close();
  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})();
