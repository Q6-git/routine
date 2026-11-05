// local-db.js — the same small db shape the Claude artifact page uses (doc/collection, set/delete,
// onSnapshot), kept on this device in localStorage. Lets habit-tracker/index.html run unchanged as a PWA.
// Swap this file for a Firestore-backed one later to sync across devices.
(function () {
  const KEY = "h6:store";
  let store = {};
  try { store = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { store = {}; }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(store)); } catch (e) { console.error(e); } };
  const copy = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const docL = {}, colL = {};
  const snap = (p) => ({ id: p.split("/").pop(), exists: p in store, data: () => copy(store[p]), metadata: { fromCache: false, hasPendingWrites: false } });
  const colSnap = (c) => ({ docs: Object.keys(store).filter((k) => k.startsWith(c + "/") && k.split("/").length === c.split("/").length + 1).map(snap), metadata: { fromCache: false } });
  const fire = (p) => {
    const c = p.split("/").slice(0, -1).join("/");
    (docL[p] || []).forEach((n) => setTimeout(() => n(snap(p))));
    (colL[c] || []).forEach((n) => setTimeout(() => n(colSnap(c))));
  };
  const db = {
    doc: (p) => ({
      onSnapshot(n) { (docL[p] = docL[p] || []).push(n); setTimeout(() => n(snap(p))); return () => { docL[p] = docL[p].filter((x) => x !== n); }; },
      async set(b) { store[p] = copy(b); save(); fire(p); },
      async delete() { delete store[p]; save(); fire(p); },
    }),
    collection: (c) => ({
      onSnapshot(n) { (colL[c] = colL[c] || []).push(n); setTimeout(() => n(colSnap(c))); return () => { colL[c] = colL[c].filter((x) => x !== n); }; },
    }),
  };
  // First run on a device: load the starting data (config + imported workout history).
  const ready = (async () => {
    if (Object.keys(store).length) return;
    try { const r = await fetch("seed.json"); if (r.ok) { store = await r.json(); save(); } } catch {}
  })();
  try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch {}

  window.claude = { use: async (name) => (name === "db" ? (await ready, db) : null) };
  window.h6Backup = {
    dump: () => JSON.stringify({ app: "하루 여섯 칸", exportedAt: new Date().toISOString(), store }, null, 1),
    restore: (text) => {
      const parsed = JSON.parse(text);
      const next = parsed && parsed.store ? parsed.store : parsed;
      if (!next || typeof next !== "object" || !Object.keys(next).some((k) => k.startsWith("config/") || k.startsWith("days/") || k.startsWith("sessions/"))) throw new Error("하루 여섯 칸 백업 파일이 아닙니다.");
      store = next; save(); location.reload();
    },
  };
})();
