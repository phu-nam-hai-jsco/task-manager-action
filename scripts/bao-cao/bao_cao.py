"""Tạo báo cáo ngày / cuối tuần / tháng từ hoạt động GitHub, ghi vào repo work-reports.

Workflow chạy lúc 00:00 giờ Việt Nam mỗi ngày, trong thư mục checkout của work-reports:
- T3..T7 lúc 00h -> báo cáo ngày cho hôm trước (T2..T6), chia buổi sáng / buổi chiều
- T2 lúc 00h     -> báo cáo cuối tuần gộp T7 + CN
- Ngày 1 lúc 00h -> thêm báo cáo tháng cho tháng trước
- CN lúc 00h     -> không tạo gì (T7 đợi gộp với CN)
Chỉ đọc các repo nguồn; chỉ ghi file trong thư mục hiện tại (work-reports).
"""
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from collections import defaultdict
from datetime import date, datetime, time, timedelta, timezone

VN = timezone(timedelta(hours=7))
API = "https://api.github.com"
TOKEN = os.environ.get("GH_READ_TOKEN", "")
ORG = os.environ.get("ORG", "phu-nam-hai-jsco")
USER = os.environ.get("USER_LOGIN", "TanNhatCMS")
EXTRA = [r.strip() for r in os.environ.get("EXTRA_REPOS", "").split(",") if r.strip()]
EXCLUDE = {r.strip() for r in os.environ.get("EXCLUDE_REPOS", "").split(",") if r.strip()}
THU = ["T2", "T3", "T4", "T5", "T6", "T7", "CN"]
COMMIT_MSG_FILE = os.path.join("..", ".commit-msg")
COMMIT_MSGS = []
ALLOWED = set()


def gh(path, params=None):
    url = path if path.startswith("http") else API + path
    if params:
        url += "?" + urllib.parse.urlencode(params)
    req = urllib.request.Request(url, headers={
        "Authorization": f"Bearer {TOKEN}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
    })
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        print(f"Lỗi {e.code} khi gọi {url}", file=sys.stderr)
        return None


def search(kind, q):
    items, page = [], 1
    while True:
        res = gh(f"/search/{kind}", {"q": q, "per_page": 100, "page": page})
        if not res or not res.get("items"):
            break
        items += res["items"]
        if len(items) >= res.get("total_count", 0) or page >= 10:
            break
        page += 1
    return items


def list_repos():
    out, page = set(), 1
    while True:
        res = gh(f"/orgs/{ORG}/repos", {"per_page": 100, "page": page, "type": "all"})
        if not res:
            break
        out |= {r["full_name"] for r in res if not r.get("archived") and r["name"] not in EXCLUDE}
        if len(res) < 100:
            break
        page += 1
    return out | set(EXTRA)


def ts(s):
    return datetime.fromisoformat(s.replace("Z", "+00:00")).astimezone(VN)


def repo_of(item):
    if item.get("repository"):
        return item["repository"]["full_name"]
    return "/".join(item["repository_url"].split("/")[-2:])


def short(full):
    return full.split("/", 1)[1]


def collect(start, end):
    """Sự kiện: (thời điểm, loại, repo, số, tiêu đề, hành động)."""
    r = f"{start.isoformat()}..{end.isoformat()}"
    ev = []
    for it in search("issues", f"is:pr author:{USER} merged:{r}"):
        ev.append((ts(it["pull_request"]["merged_at"]), "pr", repo_of(it), it["number"], it["title"], "gộp"))
    for it in search("issues", f"is:pr author:{USER} created:{r} -is:merged"):
        ev.append((ts(it["created_at"]), "pr", repo_of(it), it["number"], it["title"], "mở"))
    seen = {(e[2], e[3]) for e in ev}
    for it in search("issues", f"is:pr reviewed-by:{USER} -author:{USER} updated:{r}"):
        if (repo_of(it), it["number"]) not in seen:
            ev.append((ts(it["updated_at"]), "review", repo_of(it), it["number"], it["title"], "review"))
    for it in search("issues", f"is:issue author:{USER} created:{r}"):
        ev.append((ts(it["created_at"]), "issue", repo_of(it), it["number"], it["title"], "mở issue"))
    for it in search("issues", f"is:issue involves:{USER} closed:{r}"):
        ev.append((ts(it["closed_at"]), "issue", repo_of(it), it["number"], it["title"], "đóng issue"))
    pr_titles = {e[4] for e in ev if e[1] == "pr"}
    for it in search("commits", f"author:{USER} committer-date:{r}"):
        msg = it["commit"]["message"].splitlines()[0]
        if msg.startswith("Merge ") or msg.rsplit(" (#", 1)[0] in pr_titles:
            continue
        ev.append((ts(it["commit"]["committer"]["date"]), "commit", repo_of(it), None, msg, "commit"))
    return [e for e in ev if e[2] in ALLOWED and start <= e[0] <= end]


def lines(events):
    prs = sorted((e for e in events if e[1] == "pr"), key=lambda x: (x[2], x[3]))
    commits = [e for e in events if e[1] == "commit"]
    other = sorted((e for e in events if e[1] in ("issue", "review")), key=lambda x: (x[2], x[3]))
    out = ["- PR đã mở / gộp:" if prs else "- PR đã mở / gộp: Không có"]
    out += [f"  - [{short(e[2])}] #{e[3]} – {e[4]} ({e[5]})" for e in prs]
    if commits:
        out.append("- Commit chính:")
        by = defaultdict(list)
        for e in commits:
            by[e[2]].append(e[4])
        for repo, msgs in sorted(by.items()):
            uniq = list(dict.fromkeys(msgs))
            more = f" (+{len(uniq) - 5} commit khác)" if len(uniq) > 5 else ""
            out.append(f"  - [{short(repo)}] {'; '.join(uniq[:5])}{more}")
    else:
        out.append("- Commit chính: Không có")
    out.append("- Issue / review:" if other else "- Issue / review: Không có")
    out += [f"  - [{short(e[2])}] #{e[3]} – {e[4]} ({e[5]})" for e in other]
    return out


def ci_and_release(active, start, end):
    out = []
    for repo in sorted(active):
        parts = []
        for br in ("dev", "main"):
            runs = (gh(f"/repos/{repo}/actions/runs", {"branch": br, "per_page": 1}) or {}).get("workflow_runs") or []
            if runs:
                c = runs[0].get("conclusion") or runs[0].get("status")
                parts.append(f"{br}: {'xanh' if c == 'success' else 'đỏ' if c == 'failure' else c}")
        if parts:
            out.append(f"- [{short(repo)}] " + ", ".join(parts))
    rel = []
    for repo in sorted(active):
        for r in gh(f"/repos/{repo}/releases", {"per_page": 10}) or []:
            if r.get("published_at") and start <= ts(r["published_at"]) <= end:
                rel.append(f"[{short(repo)}] {r['tag_name']}")
    out.append("- Tag / release mới: " + (", ".join(rel) if rel else "Không có"))
    return out


def pending():
    out = [f"- [{short(repo_of(it))}] #{it['number']} – {it['title']} (PR đang mở)"
           for it in search("issues", f"is:pr is:open author:{USER}") if repo_of(it) in ALLOWED]
    out += [f"- [{short(repo_of(it))}] #{it['number']} – {it['title']} (issue đang mở)"
            for it in search("issues", f"is:issue is:open author:{USER}") if repo_of(it) in ALLOWED]
    return out or ["- Không có"]


def bounds(d1, d2=None):
    return datetime.combine(d1, time(0), VN), datetime.combine(d2 or d1, time(23, 59, 59), VN)


README = """# Báo cáo công việc

Báo cáo tự động tạo lúc 00h (giờ Việt Nam) từ hoạt động GitHub, bởi workflow
"Báo cáo công việc" trong repo task-manager-action.

- `ngay/YYYY/MM/YYYY-MM-DD.md`: báo cáo ngày T2–T6, chia buổi sáng / buổi chiều
- `cuoi-tuan/YYYY/YYYY-MM-DD_T7-CN.md`: báo cáo cuối tuần, gộp Thứ Bảy và Chủ Nhật
- `thang/YYYY/YYYY-MM.md`: báo cáo tháng
- `templates/`: mẫu của từng loại

## Báo cáo mới nhất
- Ngày: (chưa có)
- Cuối tuần: (chưa có)
- Tháng: (chưa có)
"""

TEMPLATES = {
    "ngay.md": "# BÁO CÁO CÔNG VIỆC NGÀY dd/mm/yyyy (T_)\n\n## 1. Buổi sáng\n- PR đã mở / gộp:\n- Commit chính:\n- Issue / review:\n\n## 2. Buổi chiều\n- PR đã mở / gộp:\n- Commit chính:\n- Issue / review:\n\n## 3. Trạng thái CI / bản phát hành\n\n## 4. Vướng mắc / đang chờ\n\n## 5. Kế hoạch ngày mai\n",
    "cuoi-tuan.md": "# BÁO CÁO CÔNG VIỆC CUỐI TUẦN (T7 dd/mm + CN dd/mm)\n\n## 1. Thứ Bảy\n\n## 2. Chủ Nhật (nếu có)\n\n## 3. Trạng thái CI / bản phát hành\n\n## 4. Vướng mắc / đang chờ\n\n## 5. Kế hoạch tuần tới\n",
    "thang.md": "# BÁO CÁO CÔNG VIỆC THÁNG mm/yyyy\n\n## 1. Tóm tắt\n\n## 2. Số liệu GitHub\n\n## 3. Trạng thái CI / bản phát hành\n\n## 4. Việc chính theo repo\n\n## 5. Nhìn lại (KPT)\n- Keep:\n- Problem:\n- Try:\n\n## 6. Kế hoạch tháng sau\n\n## 7. Cần cấp trên hỗ trợ / quyết định\n",
}


def ensure_skeleton():
    if not os.path.exists("README.md"):
        with open("README.md", "w", encoding="utf-8") as f:
            f.write(README)
    os.makedirs("templates", exist_ok=True)
    for name, body in TEMPLATES.items():
        p = os.path.join("templates", name)
        if not os.path.exists(p):
            with open(p, "w", encoding="utf-8") as f:
                f.write(body)


def write(path, body, msg):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(body.rstrip() + "\n")
    COMMIT_MSGS.append(msg)
    label = {"ngay": "Ngày", "cuoi-tuan": "Cuối tuần", "thang": "Tháng"}[path.split("/")[0]]
    with open("README.md", encoding="utf-8") as f:
        readme = f.read()
    readme = re.sub(rf"^- {label}:.*$", f"- {label}: [{os.path.basename(path)}]({path})", readme, flags=re.M)
    with open("README.md", "w", encoding="utf-8") as f:
        f.write(readme)


def daily(d):
    s, e = bounds(d)
    noon = datetime.combine(d, time(12), VN)
    ev = collect(s, e)
    body = [f"# BÁO CÁO CÔNG VIỆC NGÀY {d:%d/%m/%Y} ({THU[d.weekday()]})", "",
            "## 1. Buổi sáng", *lines([x for x in ev if x[0] < noon]), "",
            "## 2. Buổi chiều", *lines([x for x in ev if x[0] >= noon]), "",
            "## 3. Trạng thái CI / bản phát hành", *ci_and_release({x[2] for x in ev}, s, e), "",
            "## 4. Vướng mắc / đang chờ", *pending(), "",
            "## 5. Kế hoạch ngày mai", "- (bổ sung)"]
    write(f"ngay/{d:%Y}/{d:%m}/{d:%Y-%m-%d}.md", "\n".join(body), f"Báo cáo ngày {d:%d/%m/%Y}")


def weekend(sat):
    sun = sat + timedelta(days=1)
    s, e = bounds(sat, sun)
    split = datetime.combine(sun, time(0), VN)
    ev = collect(s, e)
    body = [f"# BÁO CÁO CÔNG VIỆC CUỐI TUẦN (T7 {sat:%d/%m} + CN {sun:%d/%m})", "",
            "## 1. Thứ Bảy", *lines([x for x in ev if x[0] < split]), "",
            "## 2. Chủ Nhật (nếu có)", *lines([x for x in ev if x[0] >= split]), "",
            "## 3. Trạng thái CI / bản phát hành", *ci_and_release({x[2] for x in ev}, s, e), "",
            "## 4. Vướng mắc / đang chờ", *pending(), "",
            "## 5. Kế hoạch tuần tới", "- (bổ sung)"]
    write(f"cuoi-tuan/{sun:%Y}/{sun:%Y-%m-%d}_T7-CN.md", "\n".join(body),
          f"Báo cáo cuối tuần {sat:%d/%m}–{sun:%d/%m/%Y}")


def month_bounds(y, m):
    nxt = date(y + (m == 12), m % 12 + 1, 1)
    return bounds(date(y, m, 1), nxt - timedelta(days=1))


def monthly(y, m):
    s, e = month_bounds(y, m)
    ps, pe = month_bounds(*((y - 1, 12) if m == 1 else (y, m - 1)))
    ev, prev = collect(s, e), collect(ps, pe)

    def count(evs, kind, act=None):
        return sum(1 for x in evs if x[1] == kind and (act is None or x[5] == act))

    by = defaultdict(list)
    for x in ev:
        if x[1] == "pr" and x[5] == "gộp":
            by[x[2]].append(f"#{x[3]} {x[4]}")
    per_repo = [f"- [{short(r)}] {len(v)} PR gộp: " + "; ".join(v[:5]) + (" …" if len(v) > 5 else "")
                for r, v in sorted(by.items())] or ["- Không có"]
    open_issues = sum(1 for it in search("issues", f"is:issue is:open author:{USER}") if repo_of(it) in ALLOWED)
    body = [f"# BÁO CÁO CÔNG VIỆC THÁNG {m:02d}/{y}", "",
            "## 1. Tóm tắt", "- (bổ sung)", "",
            "## 2. Số liệu GitHub",
            f"- PR đã gộp: {count(ev, 'pr', 'gộp')} (tháng trước: {count(prev, 'pr', 'gộp')})",
            f"- Issue đã đóng: {count(ev, 'issue', 'đóng issue')} / còn mở: {open_issues}",
            f"- Commit: {count(ev, 'commit')} (tháng trước: {count(prev, 'commit')})", "",
            "## 3. Trạng thái CI / bản phát hành", *ci_and_release({x[2] for x in ev}, s, e), "",
            "## 4. Việc chính theo repo", *per_repo, "",
            "## 5. Nhìn lại (KPT)", "- Keep:", "- Problem:", "- Try:", "",
            "## 6. Kế hoạch tháng sau", "- (bổ sung)", "",
            "## 7. Cần cấp trên hỗ trợ / quyết định", "- (bổ sung)"]
    write(f"thang/{y}/{y}-{m:02d}.md", "\n".join(body), f"Báo cáo tháng {m:02d}/{y}")


def main():
    global ALLOWED
    if not TOKEN:
        sys.exit("Thiếu token GitHub App")
    ALLOWED = list_repos()
    ensure_skeleton()
    forced = os.environ.get("FORCE_DAY", "").strip()
    if forced:
        daily(date.fromisoformat(forced))
    else:
        today = datetime.now(VN).date()
        yday = today - timedelta(days=1)
        if 1 <= today.weekday() <= 5:      # T3..T7
            daily(yday)
        elif today.weekday() == 0:         # T2
            weekend(today - timedelta(days=2))
        if today.day == 1:
            monthly(yday.year, yday.month)
    with open(COMMIT_MSG_FILE, "w", encoding="utf-8") as f:
        f.write("; ".join(COMMIT_MSGS) or "Cập nhật báo cáo")


if __name__ == "__main__":
    main()
