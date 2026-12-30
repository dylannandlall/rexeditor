#!/bin/sh
# Builds the Linux release packages from an already built release binary:
#   dist/rexeditor_<version>_<arch>.deb
#   dist/rexeditor-<version>-linux-<machine>.tar.gz
# Usage: packaging/linux/build-packages.sh [BINARY]    (run from the repository root)
# Expects dist/THIRD-PARTY-NOTICES.txt (see packaging/third-party-notices.py).
set -eu

bin=${1:-target/release/rexeditor}
version=$("$bin" --version | awk '{print $2}')
arch=$(dpkg --print-architecture)
machine=$(uname -m)
maintainer=$(sed -n 's/^authors = \["\(.*\)"\]$/\1/p' Cargo.toml)
notices=dist/THIRD-PARTY-NOTICES.txt
[ -n "$version" ] && [ -n "$maintainer" ] && [ -s "$notices" ]

# The oldest glibc that has every symbol the binary uses.
glibc=$(objdump -T "$bin" | grep -o 'GLIBC_[0-9.]*' | sed 's/GLIBC_//' | sort -Vu | tail -1)

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

root=$work/deb
doc=$root/usr/share/doc/rexeditor
install -Dm755 "$bin" "$root/usr/bin/rexeditor"
install -Dm644 packaging/linux/rexeditor.desktop "$root/usr/share/applications/rexeditor.desktop"
install -Dm644 README.md "$doc/README.md"
install -Dm644 LICENSE "$doc/copyright"
install -Dm644 "$notices" "$doc/THIRD-PARTY-NOTICES.txt"
gzip -9n "$doc/THIRD-PARTY-NOTICES.txt"
size=$(du -ks "$root/usr" | cut -f1)
mkdir "$root/DEBIAN"
# The GUI loads its display libraries at run time, so they are Recommends: apt installs
# them by default, and --no-install-recommends gives a terminal-only server install.
cat > "$root/DEBIAN/control" <<CONTROL
Package: rexeditor
Version: $version
Architecture: $arch
Maintainer: $maintainer
Installed-Size: $size
Depends: libc6 (>= $glibc), libgcc-s1
Recommends: libegl1, libgl1, libwayland-client0, libwayland-cursor0, libwayland-egl1, libx11-6, libx11-xcb1, libxcursor1, libxi6, libxkbcommon0, libxkbcommon-x11-0
Suggests: python3, wl-clipboard, xclip, zenity
Section: editors
Priority: optional
Homepage: https://github.com/dylannandlall/rexeditor
Description: hex editor and binary analysis workstation
 RexEditor views and edits binary files in a graphical window or, with --tui,
 in the terminal. It has a data inspector, overlay fields, search, entropy
 view, split and diff views, and Kaitai Struct protocol highlighting.
CONTROL
dpkg-deb --root-owner-group --build "$root" "dist/rexeditor_${version}_${arch}.deb"

name=rexeditor-$version-linux-$machine
mkdir "$work/$name"
cp "$bin" README.md LICENSE "$notices" packaging/linux/rexeditor.desktop "$work/$name/"
tar -C "$work" --owner=0 --group=0 -czf "dist/$name.tar.gz" "$name"
ls -l dist
