"""Package the reproducible project sources, public resources and example settings."""
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile


project = Path(__file__).resolve().parents[1]
destination = project / "artifacts" / "helios-source.zip"
destination.parent.mkdir(exist_ok=True)
files = [
    project / name for name in (
        ".env.example", ".gitignore", "README.md", "Start-Helios.ps1", "package.json",
        "package-lock.json", "requirements.txt", "vite.config.js", "frontend/index.html",
        "firebase.json", "firestore.rules", "firestore.indexes.json",
    )
]
files.extend((project / "backend").glob("*.py"))
for directory in ("backend/data", "frontend/src", "frontend/public", "scripts"):
    files.extend(p for p in (project / directory).rglob("*") if p.is_file() and "__pycache__" not in p.parts)
with ZipFile(destination, "w", compression=ZIP_DEFLATED, compresslevel=8) as archive:
    for source in sorted(files):
        archive.write(source, (Path("helios") / source.relative_to(project)).as_posix())
with ZipFile(destination) as archive:
    assert archive.testzip() is None
    assert "helios/.env" not in archive.namelist()
    print(f"{len(archive.namelist())} files | {destination.stat().st_size:,} bytes")
