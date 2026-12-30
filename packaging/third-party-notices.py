#!/usr/bin/env python3
"""Writes the licenses of every crate compiled into the release binary.

Usage: python packaging/third-party-notices.py TARGET_TRIPLE OUTPUT

Fails if a crate that ships no license text isn't available under MIT, whose text is
added here; such a crate needs to be handled by hand.
"""

import json
import pathlib
import subprocess
import sys

NAMES = ("license", "licence", "copying", "notice", "copyright", "unlicense", "ofl", "ufl")
MIT = """Permission is hereby granted, free of charge, to any person obtaining a copy of this \
software and associated documentation files (the "Software"), to deal in the Software without \
restriction, including without limitation the rights to use, copy, modify, merge, publish, \
distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the \
Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or \
substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT \
NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND \
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, \
DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, \
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE."""


def cargo(*args):
    run = subprocess.run(["cargo", *args], check=True, stdout=subprocess.PIPE)
    return run.stdout.decode("utf-8")


def license_texts(crate_dir):
    for path in sorted(crate_dir.rglob("*")):
        depth = len(path.relative_to(crate_dir).parts)
        name = path.name.lower()
        is_license = name.startswith(NAMES) or (path.parent.name == "fonts" and name.endswith(".txt"))
        if depth <= 2 and path.is_file() and is_license:
            if path.suffix.lower() not in (".rs", ".html", ".json"):
                text = path.read_text(encoding="utf-8", errors="replace").strip()
                yield "\n".join(line.rstrip() for line in text.splitlines())


def main():
    target, output = sys.argv[1], pathlib.Path(sys.argv[2])
    # `cargo tree` lists exactly what is compiled in; build and dev dependencies aren't.
    tree = cargo("tree", "--locked", "-p", "rex-gui", "--target", target, "-e", "normal",
                 "--prefix", "none", "--format", "{p}")
    shipped = {tuple(line.split()[:2]) for line in tree.splitlines() if line.strip()}
    metadata = json.loads(cargo("metadata", "--quiet", "--locked", "--format-version=1"))
    crates = sorted(
        (p for p in metadata["packages"] if p["source"] and (p["name"], "v" + p["version"]) in shipped),
        key=lambda p: (p["name"], p["version"]),
    )

    listing, users = [], {}
    for crate in crates:
        label = f"{crate['name']} {crate['version']}"
        listing.append(f"  {label}  ({crate['license']})  {crate['repository'] or ''}".rstrip())
        texts = list(license_texts(pathlib.Path(crate["manifest_path"]).parent))
        # The Boost license waives its notice for compiled binaries.
        if not texts and crate["license"] != "BSL-1.0":
            if "MIT" not in (crate["license"] or ""):
                sys.exit(f"{label} ({crate['license']}) has no license text; add it by hand")
            holders = ", ".join(crate["authors"]) or f"the {crate['name']} authors"
            texts = [f"MIT License\n\nCopyright (c) {holders}\n\n{MIT}"]
        for text in texts:
            labels = users.setdefault(text, [])
            if label not in labels:
                labels.append(label)

    rule = "=" * 78
    parts = [
        f"RexEditor includes the {len(crates)} third-party Rust crates listed here. Where a crate\n"
        "offers a choice of licenses, any one of them applies. License texts follow the list.\n\n"
        + "\n".join(listing)
    ]
    parts += [f"{rule}\nUsed by: {', '.join(labels)}\n\n{text}" for text, labels in users.items()]
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text("\n\n".join(parts) + "\n", encoding="utf-8", newline="\n")
    print(f"{output}: {len(crates)} crates, {len(users)} license texts")


main()
