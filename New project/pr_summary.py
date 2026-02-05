#!/usr/bin/env python3
"""
Summarize Pull Request activity by teammate and theme.

Usage examples:
  python pr_summary.py "/Users/guangjiuye/Documents/20260204testing Codex"
  python pr_summary.py "/Users/guangjiuye/Documents/20260204testing Codex" --start 2025-03-01 --end 2026-02-05
  python pr_summary.py "https://github.com/owner/repo" --range 2025-03-01:2026-02-05

Default date range: 2025-03-01 through 2026-02-05 (inclusive).

Notes:
- Local repositories: this script infers PRs from merge commits that look like
  "Merge pull request #123 ..." and uses the merge commit author as the teammate.
- Remote repositories: currently supports GitHub via the public API.
  Set GITHUB_TOKEN (or GH_TOKEN) to increase rate limits.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Dict, Iterable, List, Optional, Tuple


DATE_FMT = "%Y-%m-%d"
DEFAULT_START = dt.date(2025, 3, 1)
DEFAULT_END = dt.date(2026, 2, 5)


@dataclass
class PRItem:
    title: str
    url: Optional[str]
    merged_at: str
    theme: str
    teammate: str


def _parse_date(value: str) -> dt.date:
    try:
        return dt.datetime.strptime(value, DATE_FMT).date()
    except ValueError as exc:
        raise ValueError(f"Invalid date '{value}'. Expected YYYY-MM-DD.") from exc


def _parse_date_range(value: Optional[str], start: Optional[str], end: Optional[str]) -> Tuple[dt.date, dt.date]:
    if value:
        parts = re.split(r"[:,]", value.strip())
        if len(parts) != 2:
            raise ValueError("Date range must be in 'YYYY-MM-DD:YYYY-MM-DD' format.")
        start_date = _parse_date(parts[0])
        end_date = _parse_date(parts[1])
    elif start or end:
        if not start or not end:
            raise ValueError("Both --start and --end are required when either is provided.")
        start_date = _parse_date(start)
        end_date = _parse_date(end)
    else:
        start_date = DEFAULT_START
        end_date = DEFAULT_END

    if start_date > end_date:
        raise ValueError("Start date must be earlier than or equal to end date.")
    return start_date, end_date


def _classify_theme(title: str) -> str:
    text = title.lower()
    rules = [
        (r"\bfix\b|\bbug\b|\bhotfix\b", "Bug Fix"),
        (r"\bfeat\b|\bfeature\b|\badd\b|\bnew\b", "Feature"),
        (r"\bdoc\b|\bdocs\b|\breadme\b", "Docs"),
        (r"\brefactor\b|\bcleanup\b", "Refactor"),
        (r"\bperf\b|\bperformance\b", "Performance"),
        (r"\btest\b|\btests\b|\bqa\b", "Tests"),
        (r"\bci\b|\bpipeline\b", "CI"),
        (r"\bbuild\b|\brelease\b", "Build"),
        (r"\bchore\b|\bmaint\b", "Chore"),
        (r"\bdep\b|\bdeps\b|\bdependency\b|\bupgrade\b", "Dependencies"),
        (r"\bsecurity\b|\bsec\b", "Security"),
        (r"\bui\b|\bux\b|\bdesign\b", "UI/UX"),
    ]
    for pattern, theme in rules:
        if re.search(pattern, text):
            return theme
    return "Other"


def _is_git_repo(path: str) -> bool:
    return os.path.isdir(path) and os.path.isdir(os.path.join(path, ".git"))


def _run_git(repo_path: str, args: List[str]) -> str:
    try:
        result = subprocess.run(
            ["git", "-C", repo_path] + args,
            check=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        return result.stdout
    except FileNotFoundError as exc:
        raise RuntimeError("Git is not installed or not available on PATH.") from exc
    except subprocess.CalledProcessError as exc:
        raise RuntimeError(exc.stderr.strip() or "Git command failed.") from exc


def _git_remote_url(repo_path: str) -> Optional[str]:
    try:
        url = _run_git(repo_path, ["config", "--get", "remote.origin.url"]).strip()
    except RuntimeError:
        return None
    return url or None


def _normalize_github_base(url: str) -> Optional[str]:
    if not url:
        return None
    match = re.match(r"^git@github\.com:([^/]+)/([^/]+?)(?:\.git)?$", url)
    if match:
        owner, repo = match.group(1), match.group(2)
        return f"https://github.com/{owner}/{repo}"
    match = re.match(r"^https?://github\.com/([^/]+)/([^/]+?)(?:\.git)?/?$", url)
    if match:
        owner, repo = match.group(1), match.group(2)
        return f"https://github.com/{owner}/{repo}"
    return None


def _extract_pr_title(subject: str, body: str) -> str:
    lines = [line.strip() for line in body.splitlines() if line.strip()]
    if lines and lines[0].startswith("Merge pull request"):
        if len(lines) > 1:
            return lines[1]
    if lines and lines[0].startswith("Merge PR"):
        if len(lines) > 1:
            return lines[1]
    # Fallback: strip the merge prefix to approximate title
    subject = re.sub(r"^Merge pull request #\d+ from [^ ]+ ?", "", subject).strip()
    subject = re.sub(r"^Merge PR #\d+: ?", "", subject).strip()
    return subject or "Untitled PR"


def _summarize_local(repo_path: str, start: dt.date, end: dt.date) -> List[PRItem]:
    if not _is_git_repo(repo_path):
        raise ValueError(f"Not a valid Git repository: {repo_path}")

    log_format = "%H%x1f%an%x1f%ad%x1f%B%x1e"
    raw = _run_git(
        repo_path,
        [
            "log",
            "--merges",
            f"--since={start.strftime(DATE_FMT)}",
            f"--until={end.strftime(DATE_FMT)}",
            "--date=short",
            f"--pretty=format:{log_format}",
        ],
    )
    base_url = _normalize_github_base(_git_remote_url(repo_path) or "")
    prs: List[PRItem] = []
    for record in raw.strip("\n\x1e").split("\x1e"):
        if not record.strip():
            continue
        parts = record.split("\x1f")
        if len(parts) < 4:
            continue
        commit_hash, author, date_str, body = parts[0], parts[1], parts[2], parts[3]
        subject = body.splitlines()[0].strip() if body else ""
        pr_match = re.search(r"Merge pull request #(\d+)", subject)
        pr_alt_match = re.search(r"Merge PR #(\d+)", subject)
        pr_num = None
        if pr_match:
            pr_num = pr_match.group(1)
        elif pr_alt_match:
            pr_num = pr_alt_match.group(1)
        if not pr_num:
            continue
        title = _extract_pr_title(subject, body)
        url = f"{base_url}/pull/{pr_num}" if base_url else None
        theme = _classify_theme(title)
        prs.append(
            PRItem(
                title=title,
                url=url,
                merged_at=date_str,
                theme=theme,
                teammate=author or "Unknown",
            )
        )
    return prs


def _http_get_json(url: str, headers: Dict[str, str]) -> Tuple[List[dict], dict]:
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req) as resp:
        body = resp.read().decode("utf-8")
        return json.loads(body), dict(resp.headers)


def _parse_github_repo(repo_path: str) -> Tuple[str, str]:
    if repo_path.startswith("git@github.com:"):
        match = re.match(r"^git@github\.com:([^/]+)/([^/]+?)(?:\.git)?$", repo_path)
        if match:
            return match.group(1), match.group(2)
    if "github.com/" in repo_path:
        match = re.match(r"^https?://github\.com/([^/]+)/([^/]+?)(?:\.git)?/?$", repo_path)
        if match:
            return match.group(1), match.group(2)
    # Accept owner/repo shorthand if the path doesn't exist locally
    match = re.match(r"^([\w.-]+)/([\w.-]+)$", repo_path)
    if match:
        return match.group(1), match.group(2)
    raise ValueError("Only GitHub URLs (or owner/repo) are supported for remote repositories.")


def _has_next_link(headers: dict) -> bool:
    link = headers.get("Link", "")
    return 'rel="next"' in link


def _summarize_github(repo_path: str, start: dt.date, end: dt.date) -> List[PRItem]:
    owner, repo = _parse_github_repo(repo_path)
    token = os.getenv("GITHUB_TOKEN") or os.getenv("GH_TOKEN")
    headers = {
        "Accept": "application/vnd.github+json",
        "User-Agent": "pr-summary-script",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"

    prs: List[PRItem] = []
    page = 1
    while True:
        url = (
            f"https://api.github.com/repos/{owner}/{repo}/pulls"
            f"?state=closed&per_page=100&page={page}&sort=updated&direction=desc"
        )
        try:
            data, resp_headers = _http_get_json(url, headers)
        except urllib.error.HTTPError as exc:
            body = exc.read().decode("utf-8", errors="ignore")
            raise RuntimeError(
                f"GitHub API request failed ({exc.code}). {body.strip()}"
            ) from exc
        except urllib.error.URLError as exc:
            raise RuntimeError(f"Network error while calling GitHub API: {exc}") from exc

        if not data:
            break

        for pr in data:
            merged_at = pr.get("merged_at")
            if not merged_at:
                continue
            merged_dt = dt.datetime.fromisoformat(merged_at.replace("Z", "+00:00")).date()
            if merged_dt < start or merged_dt > end:
                continue
            title = pr.get("title") or "Untitled PR"
            url = pr.get("html_url")
            teammate = (pr.get("user") or {}).get("login") or "Unknown"
            theme = _classify_theme(title)
            prs.append(
                PRItem(
                    title=title,
                    url=url,
                    merged_at=merged_dt.strftime(DATE_FMT),
                    theme=theme,
                    teammate=teammate,
                )
            )

        if not _has_next_link(resp_headers):
            break
        page += 1

    return prs


def summarize_prs(repo_path: str, date_range: Optional[Tuple[str, str] | str]) -> Dict[str, List[Dict[str, str]]]:
    """
    Return a dict keyed by teammate name, each with a list of PR dicts.
    date_range can be:
      - None (use default)
      - "YYYY-MM-DD:YYYY-MM-DD"
      - ("YYYY-MM-DD", "YYYY-MM-DD")
    """
    if isinstance(date_range, tuple):
        start, end = _parse_date_range(None, date_range[0], date_range[1])
    else:
        start, end = _parse_date_range(date_range, None, None)

    if os.path.exists(repo_path):
        pr_items = _summarize_local(repo_path, start, end)
    else:
        pr_items = _summarize_github(repo_path, start, end)

    summary: Dict[str, List[Dict[str, str]]] = {}
    for pr in pr_items:
        summary.setdefault(pr.teammate, []).append(
            {
                "title": pr.title,
                "link": pr.url or "",
                "merged_at": pr.merged_at,
                "theme": pr.theme,
            }
        )
    return summary


def _print_summary(summary: Dict[str, List[Dict[str, str]]]) -> None:
    if not summary:
        print("No PRs found in the specified time range.")
        return

    for teammate in sorted(summary.keys(), key=str.lower):
        prs = summary[teammate]
        print(f"Teammate: {teammate} ({len(prs)})")
        themes: Dict[str, List[Dict[str, str]]] = {}
        for pr in prs:
            themes.setdefault(pr["theme"], []).append(pr)
        for theme in sorted(themes.keys(), key=str.lower):
            items = sorted(themes[theme], key=lambda p: p["merged_at"])
            print(f"  Theme: {theme} ({len(items)})")
            for pr in items:
                link = pr["link"] or "N/A"
                print(f"    - {pr['merged_at']} | {pr['title']} | {link}")
        print()


def main() -> int:
    parser = argparse.ArgumentParser(description="Summarize PRs by teammate and theme.")
    parser.add_argument("repo", help="Local repo path or GitHub URL (or owner/repo).")
    parser.add_argument("--range", dest="range_str", help="Date range 'YYYY-MM-DD:YYYY-MM-DD'.")
    parser.add_argument("--start", help="Start date YYYY-MM-DD.")
    parser.add_argument("--end", help="End date YYYY-MM-DD.")
    args = parser.parse_args()

    try:
        start, end = _parse_date_range(args.range_str, args.start, args.end)
        summary = summarize_prs(args.repo, (start.strftime(DATE_FMT), end.strftime(DATE_FMT)))
    except Exception as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1

    _print_summary(summary)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
