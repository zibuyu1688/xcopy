"""Build separate Chinese and English Chrome extension ZIP packages."""

import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile


ROOT = Path(__file__).resolve().parent
FILES = (
    "ai-providers.js", "background.js", "content.css", "content.js", "export-content.js",
    "options.css", "options.html", "options.js",
    "popup.css", "popup.html", "popup.js",
    "icons/icon-16.png", "icons/icon-32.png", "icons/icon-48.png", "icons/icon-128.png",
)
EDITIONS = (("zh_CN", "zh-CN", "README.md"), ("en", "en", "README.en.md"))


def main():
    manifest = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))
    downloads = ROOT / "downloads"
    downloads.mkdir(exist_ok=True)
    for locale, tag, readme in EDITIONS:
        folder = f"xcopy-{tag}"
        path = downloads / f"{folder}.zip"
        localized = {**manifest, "default_locale": locale}
        with ZipFile(path, "w", ZIP_DEFLATED) as package:
            package.writestr(f"{folder}/manifest.json", json.dumps(localized, ensure_ascii=False, indent=2) + "\n")
            for relative in (*FILES, f"_locales/{locale}/messages.json"):
                package.write(ROOT / relative, f"{folder}/{relative}")
            package.write(ROOT / readme, f"{folder}/README.md")
        print(path)


if __name__ == "__main__":
    main()
