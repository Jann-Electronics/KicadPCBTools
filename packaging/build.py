"""Builds the package for KiCad's Plugin and Content Manager in dist/.

Next to the ZIP it leaves the metadata.json for the official repository, with the download data.
"""
import hashlib
import json
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PACKAGING = ROOT / "packaging"
DIST = ROOT / "dist"
PLUGIN = ("pcb_tools.py", "plugin.json", "requirements.txt", "LICENSE", "host", "pcb", "tools", "web", "resources")
DOWNLOAD_URL = "https://github.com/Jann-Electronics/KicadPCBTools/releases/download/v{version}/{file}"


def read_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def package_files() -> list[tuple[str, Path]]:
    """Name in the ZIP and file on disk."""
    files = [("metadata.json", PACKAGING / "metadata.json"), ("resources/icon.png", PACKAGING / "icon.png")]
    for name in PLUGIN:
        path = ROOT / name
        found = sorted(p for p in path.rglob("*") if p.is_file()) if path.is_dir() else [path]
        files += [(f"plugins/{p.relative_to(ROOT).as_posix()}", p) for p in found if "__pycache__" not in p.parts]
    return files


def main() -> None:
    metadata = read_json(PACKAGING / "metadata.json")
    release = metadata["versions"][0]
    version = release["version"]
    if read_json(ROOT / "ui" / "package.json")["version"] != version:
        raise SystemExit("The version of packaging/metadata.json and ui/package.json is not the same.")
    # The About button shows the version that was there when web/ was built.
    if not any(f'"{version}"' in path.read_text(encoding="utf-8") for path in (ROOT / "web").glob("*.js")):
        raise SystemExit(f"web/ was not built with version {version}. Run 'npm --prefix ui run build'.")
    if read_json(ROOT / "plugin.json")["identifier"] != metadata["identifier"]:
        raise SystemExit("The identifier of packaging/metadata.json and plugin.json is not the same.")

    DIST.mkdir(exist_ok=True)
    target = DIST / f"pcb-tools-{version}.zip"
    size = 0
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, path in package_files():
            content = path.read_bytes()
            size += len(content)
            # With the default date of ZipInfo, the same files always give the same hash.
            archive.writestr(zipfile.ZipInfo(name), content, zipfile.ZIP_DEFLATED)

    content = target.read_bytes()
    release.update(
        download_url=DOWNLOAD_URL.format(version=version, file=target.name),
        download_sha256=hashlib.sha256(content).hexdigest(),
        download_size=len(content),
        install_size=size,
    )
    (DIST / "metadata.json").write_text(json.dumps(metadata, indent=4, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"{target}\nSHA-256: {release['download_sha256']}")


if __name__ == "__main__":
    main()
