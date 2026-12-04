"""Auto-detect new Riot Data Dragon TFT patches, rebuild catalog/fingerprints if changed,
sync live ranked stats (MetaTFT + LoLCHESS + Team Planner codes), refresh manifest hashes,
and validate the published data pack.

Designed to run both manually and on a daily GitHub Actions cron schedule so the desktop
overlay can hot-reload updated data packs without requiring users to reinstall the app.
"""

import argparse
import hashlib
import json
import subprocess
import sys
import tempfile
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

from build_catalog import SOURCE_FILES, source_urls


ROOT = Path(__file__).resolve().parent
DDRAGON_VERSIONS_URL = "https://ddragon.leagueoflegends.com/api/versions.json"
USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) TFT-Pack-AutoUpdater/1.0"


def fetch_bytes(url: str, timeout: int = 30) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    return sha256_bytes(path.read_bytes())


def atomic_write_json(path: Path, payload: dict) -> None:
    content = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        tmp_path = Path(tmp.name)
    try:
        tmp_path.write_text(content, encoding="utf-8", newline="\n")
        tmp_path.replace(path)
    finally:
        tmp_path.unlink(missing_ok=True)


def detect_latest_ddragon_build() -> str:
    versions = json.loads(fetch_bytes(DDRAGON_VERSIONS_URL))
    if not isinstance(versions, list) or not versions:
        raise RuntimeError("Empty Data Dragon versions.json response")
    return str(versions[0])


def download_ddragon_sources(build: str, dest_dir: Path, patch: str, set_num: int) -> dict:
    dest_dir.mkdir(parents=True, exist_ok=True)
    provenance = {}
    for filename, url in source_urls(build).items():
        raw = fetch_bytes(url)
        doc = json.loads(raw)
        if doc.get("version") != build:
            raise ValueError(f"DDragon version mismatch in {filename}: {doc.get('version')} != {build}")
        (dest_dir / filename).write_bytes(raw)
        provenance[filename] = {
            "url": url,
            "sha256": sha256_bytes(raw),
            "bytes": len(raw),
        }

    manifest = {
        "set": set_num,
        "patch": patch,
        "data_dragon_build": build,
        "locale": "zh_TW",
        "sources": provenance,
    }
    atomic_write_json(dest_dir / "manifest.json", manifest)
    return manifest


def refresh_manifest_hashes(current: dict, latest_build: str | None = None) -> dict:
    now_utc = datetime.now(timezone.utc)
    today = now_utc.strftime("%Y-%m-%d")
    pack_ts = now_utc.strftime("%Y%m%d-%H%M")
    if latest_build:
        current["data_dragon_build"] = latest_build
    current["checked_on"] = today
    current["updated_at"] = now_utc.strftime("%Y-%m-%dT%H:%M:%SZ")
    current["pack_version"] = f"{current['patch']}-{current['data_dragon_build']}-{pack_ts}"

    tracked = [
        current["rules"],
        current["catalog"],
        current["comps"],
        current["source_manifest"],
        current["live_stats"],
        current["fingerprints"],
    ]
    if current.get("vision_config"):
        tracked.append(current["vision_config"])
    current["sha256"] = {rel: sha256_file(ROOT / rel) for rel in tracked if (ROOT / rel).exists()}
    return current


def main() -> None:
    parser = argparse.ArgumentParser(description="Auto-sync TFT data pack from official Data Dragon + live stats.")
    parser.add_argument("--check-only", action="store_true", help="Only check latest Data Dragon build without modifying files.")
    parser.add_argument("--force-catalog", action="store_true", help="Force re-download of Data Dragon sources and rebuild catalog + fingerprints.")
    parser.add_argument("--stats-only", action="store_true", help="Skip Data Dragon check and only refresh live ranked stats + manifest hashes.")
    args = parser.parse_args()

    current_path = ROOT / "current.json"
    current = json.loads(current_path.read_bytes())
    active_build = current.get("data_dragon_build", "")
    set_num = int(current["set"])
    patch = current["patch"]

    latest_build = active_build
    catalog_updated = False

    if not args.stats_only:
        latest_build = detect_latest_ddragon_build()
        print(f"Active Data Dragon build: {active_build} | Latest Riot Data Dragon: {latest_build}")
        if args.check_only:
            needs_update = latest_build != active_build
            print(f"Check result: {'UPDATE_AVAILABLE' if needs_update else 'UP_TO_DATE'}")
            return

        if args.force_catalog or latest_build != active_build:
            print(f"New Data Dragon build detected ({active_build} -> {latest_build}); downloading zh-TW TFT sources...")
            manifest_path = ROOT / current["source_manifest"]
            source_dir = manifest_path.parent
            with tempfile.TemporaryDirectory(prefix="tft-ddragon-stage-") as stage_dir:
                stage = Path(stage_dir)
                download_ddragon_sources(latest_build, stage, patch=patch, set_num=set_num)
                # Verify downloaded catalog builds cleanly before replacing published sources
                stage_catalog = stage / "catalog.json"
                subprocess.run(
                    [
                        sys.executable,
                        str(ROOT / "build_catalog.py"),
                        "--patch",
                        patch,
                        "--build",
                        latest_build,
                        "--source-dir",
                        str(stage),
                        "--output",
                        str(stage_catalog),
                    ],
                    check=True,
                )
                # Safety check: ensure champion count didn't collapse unexpectedly
                built_cat = json.loads(stage_catalog.read_bytes())
                if len(built_cat.get("champions", [])) < 50:
                    raise RuntimeError(f"Aborted: built catalog has only {len(built_cat.get('champions', []))} champions")

                # Atomically commit staged sources & catalog
                for fname in (*SOURCE_FILES, "manifest.json"):
                    (source_dir / fname).write_bytes((stage / fname).read_bytes())
                (ROOT / current["catalog"]).write_bytes(stage_catalog.read_bytes())
                catalog_updated = True
                print(f"Updated catalog ({len(built_cat['champions'])} champions, {len(built_cat['augments'])} augments).")

    # Always refresh live ranked stats (MetaTFT + LoLCHESS + Team Planner hex codes)
    print("Syncing live ranked stats...")
    subprocess.run([sys.executable, str(ROOT / "sync_live_stats.py")], check=True)

    # Rebuild visual fingerprints only when catalog/Data Dragon build changed
    if catalog_updated:
        print("Rebuilding visual fingerprints for updated Data Dragon build...")
        subprocess.run([sys.executable, str(ROOT / "build_fingerprints.py")], check=True)

    # Refresh manifest hashes & pack_version
    updated_current = refresh_manifest_hashes(current, latest_build=latest_build)
    atomic_write_json(current_path, updated_current)

    # Run full integrity validation
    subprocess.run([sys.executable, str(ROOT / "validate_snapshot.py")], check=True)
    print(f"Auto-update complete. Active pack_version={updated_current['pack_version']}")


if __name__ == "__main__":
    main()
