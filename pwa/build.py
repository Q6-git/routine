"""Build the installable PWA from the artifact page.

habit-tracker/index.html stays the single source of the app. This wraps it in a full HTML document
with the PWA head (manifest, icons, theme colour), swaps the Claude db for local-db.js, adds a
device backup panel and the service-worker registration, and writes seed.json for first launch.

Usage: python3 pwa/build.py
"""
import json
import pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC = ROOT / "habit-tracker" / "index.html"
OUT = ROOT / "pwa"

page = SRC.read_text(encoding="utf-8")

HEAD = """<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#2C7A6A">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="여섯 칸">
<link rel="manifest" href="manifest.webmanifest">
<link rel="icon" href="icon-192.png">
<link rel="apple-touch-icon" href="icon-192.png">
<style>:root{padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}body{margin:0}img{max-width:100%}[hidden]{display:none!important}</style>
<script src="local-db.js"></script>
</head>
<body>
"""

BACKUP = """
  <section class="panel" id="backupPanel" aria-labelledby="backupTitle">
    <h2 id="backupTitle">이 기기 백업</h2>
    <p class="muted" style="margin:0">기록은 이 휴대폰에만 저장됩니다. 폰을 바꾸기 전이나 한 달에 한 번, 백업 파일을 저장해 두세요. 이 파일을 Claude에게 올리면 그대로 코칭에 쓸 수 있습니다.</p>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button class="btn" id="backupSave">백업 파일 저장</button>
      <label class="btn" for="backupFile" style="cursor:pointer">백업 불러오기</label>
      <input type="file" id="backupFile" accept="application/json,.json" hidden>
    </div>
    <div id="backupMsg" class="muted"></div>
  </section>
</main>"""

TAIL = """
<script>
(function () {
  const msg = (t) => { document.getElementById("backupMsg").textContent = t; };
  document.getElementById("backupSave").addEventListener("click", () => {
    const blob = new Blob([window.h6Backup.dump()], { type: "application/json" });
    const a = document.createElement("a");
    const d = new Date(); const p = (n) => String(n).padStart(2, "0");
    a.href = URL.createObjectURL(blob); a.download = `하루여섯칸-백업-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}.json`;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    msg("백업 파일을 저장했어요.");
  });
  document.getElementById("backupFile").addEventListener("change", async (e) => {
    const f = e.target.files && e.target.files[0]; if (!f) return;
    try { window.h6Backup.restore(await f.text()); } catch (err) { msg(err.message || "파일을 읽지 못했어요."); }
  });
  if ("serviceWorker" in navigator) window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));
})();
</script>
</body>
</html>
"""

assert page.count("</main>") == 1, "expected one </main> in the page"
html = HEAD + page.replace("</main>", BACKUP) + TAIL
(OUT / "index.html").write_text(html, encoding="utf-8")

# first-launch data: settings, sober start, and the imported workout history
seed = {
    "config/main": {"startDate": "2026-11-05", "soberSince": "2026-11-03", "ifThen": "0.00 한 캔 마신다"},
    "days/2026-11-03": {"date": "2026-11-03", "habits": {}, "nodrink": True, "cause": None, "regret": "", "improve": ""},
    "days/2026-11-04": {"date": "2026-11-04", "habits": {}, "nodrink": True, "cause": None, "regret": "", "improve": ""},
}
for s in json.loads((ROOT / "pt" / "migration" / "sessions.json").read_text(encoding="utf-8")):
    seed["sessions/" + s["doc_id"]] = s["data"]
(OUT / "seed.json").write_text(json.dumps(seed, ensure_ascii=False), encoding="utf-8")
print(f"wrote {OUT / 'index.html'} and seed.json ({len(seed)} docs)")
