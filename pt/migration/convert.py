"""Convert pt/workout-log.md (free-form Samsung Notes export) into session documents
for the 하루 여섯 칸 artifact DB (collection `sessions`, one doc per date).

Usage: python3 convert.py ../workout-log.md out_dir
Writes out_dir/sessions.json (list of {doc_id, data}) and prints anything it skipped.
"""
import json
import re
import sys

NAMES = {
    "chest press": "chest_press", "pectoral fly": "pec_fly", "pull down": "pulldown",
    "row": "row", "seated leg press": "leg_press", "leg extension": "leg_ext",
    "leg curl (drax)": "leg_curl_drax", "leg curl": "leg_curl", "abductor": "hip_abd",
    "overhead press": "overhead_press", "arm curl": "arm_curl", "rdl": "rdl",
    "hip adduction": "hip_add", "standing lateral raise": "lateral_raise",
    "arm extension": "arm_ext", "rear deltoid": "rear_delt", "lat machine": "lat_machine",
    "맨몸스쿼트": "bw_squat", "스쿼트": "bw_squat", "카프레이즈": "calf_raise", "크런치": "crunch",
    "푸쉬업": "pushup", "친업": "chinup", "레그레이즈": "leg_raise",
}
PLAN = {"상체": "upper", "하체": "lower", "맨몸": "home", "중단 세션": "upper"}
skipped = []


def parse_sets(spec):
    """'90×12, 12, 110×12(0), 8(0)' / '50 × 15 × 4세트' / '40회 × 4세트' / '5회, 4회'."""
    spec = spec.replace("**", "").strip()
    spec = re.sub(r"\s*←.*$", "", spec)
    m = re.fullmatch(r"(?:바\+)?([\d.]+)\s*(?:kg)?\s*×\s*(\d+)(\(0\))?\s*×\s*(\d+)세트(.*)", spec)
    if m:
        w, r, z, n, rest = float(m[1]), int(m[2]), m[3], int(m[4]), m[5]
        sets = [{"w": w, "r": r, "rir": "0" if z else None} for _ in range(n)]
        last = re.search(r"마지막\s*(\d+)\(0\)", rest)
        if last:
            sets[-1]["rir"] = "0"
        return sets
    m = re.fullmatch(r"(\d+)회\s*×\s*(\d+)세트", spec)
    if m:
        return [{"w": None, "r": int(m[1]), "rir": None} for _ in range(int(m[2]))]
    if re.fullmatch(r"(\d+회,?\s*)+", spec):
        return [{"w": None, "r": int(x), "rir": None} for x in re.findall(r"(\d+)회", spec)]
    sets, w = [], None
    for part in [p.strip() for p in spec.split(",") if p.strip()]:
        m = re.fullmatch(r"(?:([\d.]+)\s*×\s*)?(\d+|\?)(\(0\))?", part)
        if not m:
            return None
        if m[1]:
            w = float(m[1])
        if m[2] == "?" or m[2] == "0":
            continue  # unknown reps / skipped set
        sets.append({"w": w, "r": int(m[2]), "rir": "0" if m[3] else None})
    return sets or None


def cardio(line):
    kind = None
    for k, v in (("BikeErg", "사이클(BikeErg)"), ("사이클", "사이클(BikeErg)"), ("수영", "수영"),
                 ("조깅", "러닝"), ("러닝", "러닝")):
        if k in line:
            kind = v
            break
    if not kind:
        return None
    mins = 0
    h = re.search(r"(\d+)시간", line)
    if h:
        mins += 60 * int(h[1])
    mm = re.search(r"(\d+)분", line)
    if mm:
        mins += int(mm[1])
    km = re.search(r"([\d.]+)km", line)
    m_ = re.search(r"([\d,]+)m\b", line)
    dist = float(km[1]) if km else (int(m_[1].replace(",", "")) / 1000 if m_ else None)
    return {"kind": kind, "min": mins, "km": dist, "done": True, "warmup": "웜업" in line or "10분" in line and "러닝" in line and (dist or 0) < 2}


def main(src, out):
    sessions, cur = [], None
    for raw in open(src, encoding="utf-8"):
        line = raw.rstrip()
        h = re.match(r"## (\d{4}-\d{2}-\d{2})\s*(?:\((.*?)\))?", line)
        if h:
            label = h[2] or ""
            plan = next((v for k, v in PLAN.items() if k in label), "cardio")
            if plan == "home":
                plan = "home_lower" if "스쿼트" in open(src, encoding="utf-8").read().split(line)[1].split("##")[0] else "home_upper"
            cur = {"date": h[1], "plan": plan, "condition": None, "entries": [], "cardio": [],
                   "note": label, "short": "중단" in line, "imported": True}
            sessions.append(cur)
            continue
        if not cur or not line.startswith("- "):
            continue
        body = line[2:].strip()
        if "1종목만" in body:
            cur["short"] = True
            continue
        if body.startswith("스트레칭") or body.startswith("(종목 미상)"):
            continue
        c = cardio(body)
        if c and not re.match(r"[a-z]", body):
            cur["cardio"].append(c)
            for part in body.split("/")[1:]:
                if "스트레칭" in part:
                    pass
            continue
        key = None
        low = body.lower().replace("**", "")
        for name in sorted(NAMES, key=len, reverse=True):
            if low.startswith(name):
                key, rest = NAMES[name], body.replace("**", "")[len(name):].strip()
                break
        if not key:
            skipped.append((cur["date"], body))
            continue
        rest = re.sub(r"^\(drax\)\s*", "", rest)
        rest = re.sub(r"\(첫 시도\)", "", rest).strip()
        sets = parse_sets(rest)
        if not sets:
            skipped.append((cur["date"], body))
            continue
        for s in sets:
            s["done"] = True
        cur["entries"].append({"ex": key, "sets": sets})
    for s in sessions:
        s["updatedAt"] = "2026-11-05T00:00:00.000Z"
    json.dump([{"doc_id": s["date"], "data": s} for s in sessions], open(f"{out}/sessions.json", "w"), ensure_ascii=False, indent=1)
    print(len(sessions), "sessions")
    for d, b in skipped:
        print("SKIPPED", d, b)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
