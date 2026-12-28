"""Manage the demo warm window as a native KEDA cron rule on Gateway and Catalog.

Azure evaluates the rule itself, so the window does not depend on GitHub schedule delays or OIDC.
minReplicas stays 0: outside the listed dates both apps still scale to zero.

  python b2_schedule.py --mode on --start 2026-12-29 --days 1 --end-hour 16          (dry run)
  python b2_schedule.py --mode on --start 2026-12-29 --days 1 --end-hour 16 --apply
  python b2_schedule.py --mode off --apply
"""
from __future__ import annotations

import argparse
from datetime import date, datetime, timedelta, timezone
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time

VIETNAM = timezone(timedelta(hours=7))
APPS = ("gateway", "catalog")
RG = "rg-smarttravel-b1"
RULE_PREFIX = "warm-window"
END_HOURS = (16, 18, 20)
MAX_DAYS = 7


def warm_rules(start: date, days: int, end_hour: int, today: date | None = None) -> list[dict]:
    """One cron rule per calendar month, limited to explicit dates so nothing stays warm by accident."""
    today = today or datetime.now(VIETNAM).date()
    if not 1 <= days <= MAX_DAYS:
        raise ValueError(f"days must be 1..{MAX_DAYS}")
    if end_hour not in END_HOURS:
        raise ValueError(f"end hour must be one of {END_HOURS}")
    if not today <= start <= today + timedelta(days=30):
        raise ValueError("start must be within the next 30 days")
    months: dict[int, list[int]] = {}
    for offset in range(days):
        day = start + timedelta(days=offset)
        months.setdefault(day.month, []).append(day.day)
    return [
        {
            "name": f"{RULE_PREFIX}-{month:02d}",
            "custom": {
                "type": "cron",
                "metadata": {
                    "timezone": "Asia/Ho_Chi_Minh",
                    "start": f"50 7 {dates[0]}-{dates[-1]} {month} *",
                    "end": f"0 {end_hour} {dates[0]}-{dates[-1]} {month} *",
                    "desiredReplicas": "1",
                },
            },
        }
        for month, dates in months.items()
    ]


def merge_rules(existing: list[dict] | None, warm: list[dict]) -> list[dict]:
    """Replace only our own rules. HTTP and RabbitMQ rules must survive."""
    return [rule for rule in existing or [] if not rule["name"].startswith(RULE_PREFIX)] + warm


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--mode", choices=("on", "off"), required=True)
    parser.add_argument("--start", type=date.fromisoformat, help="First warm date in Vietnam, YYYY-MM-DD")
    parser.add_argument("--days", type=int, default=1)
    parser.add_argument("--end-hour", type=int, default=16)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    warm: list[dict] = []
    if args.mode == "on":
        try:
            warm = warm_rules(args.start or datetime.now(VIETNAM).date(), args.days, args.end_hour)
        except ValueError as error:
            parser.error(str(error))
    print(json.dumps({"apps": APPS, "rules": warm, "apply": args.apply}, indent=2))
    if not args.apply:
        return
    az = shutil.which("az") or shutil.which("az.cmd")
    if not az:
        raise SystemExit("Azure CLI missing")

    def cli(*argv: str) -> dict:
        result = subprocess.run([az, *argv, "--only-show-errors", "-o", "json"], capture_output=True, text=True,
                                encoding="utf-8", errors="replace", timeout=90)
        if result.returncode:
            # Avoid emitting command responses that could contain credentials.
            raise RuntimeError("Azure CLI operation failed: " + " ".join(argv[:2]))
        return json.loads(result.stdout or "{}")

    # Refuse to operate in another subscription, even if the resource names match.
    expected = os.environ.get("AZURE_SUBSCRIPTION_ID")
    if not expected or cli("account", "show").get("id") != expected:
        raise SystemExit("AZURE_SUBSCRIPTION_ID must match the selected subscription")
    failures = []
    for app in APPS:
        try:
            current = cli("containerapp", "show", "-g", RG, "-n", app)
            props = current["properties"]
            if props["configuration"].get("activeRevisionsMode") != "Single":
                raise RuntimeError("Single revision mode required")
            scale = props["template"]["scale"]
            rules = merge_rules(scale.get("rules"), warm)
            if rules != (scale.get("rules") or []) or scale.get("minReplicas"):
                scale.update(rules=rules, minReplicas=0)
                # JSON merge patch: containers, secrets and volumes stay exactly as deployed.
                with tempfile.TemporaryDirectory() as directory:
                    body = Path(directory) / "body.json"
                    body.write_text(json.dumps({"properties": {"template": {"scale": scale}}}), encoding="utf-8")
                    cli("rest", "--method", "patch", "--body", f"@{body}", "--url",
                        f"https://management.azure.com{current['id']}?api-version=2025-01-01")
            wanted = {rule["name"] for rule in rules}
            for attempt in range(24):
                props = cli("containerapp", "show", "-g", RG, "-n", app)["properties"]
                names = {rule["name"] for rule in props["template"]["scale"].get("rules") or []}
                if (props.get("provisioningState") == "Succeeded" and names == wanted
                        and props.get("latestRevisionName") == props.get("latestReadyRevisionName")):
                    print(f"{app} rules={sorted(names)} ready=True")
                    break
                time.sleep(5)
            else:
                failures.append(app)
        except (RuntimeError, KeyError, ValueError, subprocess.TimeoutExpired) as error:
            failures.append(app)
            print(f"{app} failed: {type(error).__name__}")
    if failures:
        raise SystemExit("Warm window failed for " + ", ".join(failures))


if __name__ == "__main__":
    main()
