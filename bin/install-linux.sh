#!/bin/bash
set -euo pipefail
export PATH=/usr/bin:/bin
umask 077
if [[ $# != 3 || -z $3 ]]; then
  echo 'Usage: install-linux.sh ARCHIVE ALLOWED_SIGNERS DESTINATION' >&2
  exit 1
fi
archive=$1
signers=$2
dest=$3
if [[ ! -f $archive || ! -f $archive.sig || ! -f $signers ]]; then
  echo 'Expected an archive, its .sig file and an allowed signers file' >&2
  exit 1
fi
if [[ -e $dest || -L $dest ]]; then
  echo 'Installation destination already exists' >&2
  exit 1
fi
parent=$(realpath -e -- "$(dirname -- "$dest")")
work=$(mktemp -d "$parent/.unikit-install-XXXXXXXX")
trap 'chmod -R u+rwX -- "$work"; rm -rf -- "$work"' EXIT
cp -- "$archive" "$work/archive"
ssh-keygen -Y verify -n unikit-desktop -I publisher -f "$signers" -s "$archive.sig" < "$work/archive"
mkdir "$work/app"
bsdtar -xf "$work/archive" -C "$work/app" --no-same-owner --no-same-permissions --no-xattrs --no-acls --no-fflags
libs=("$work/app/host-lib"/libstd-*.so)
if [[ -L $work/app/host-lib || ${#libs[@]} != 1 || ! ${libs[0]} =~ /libstd-[0-9a-f]{16}\.so$ ]]; then
  echo 'Expected one bundled Rust standard library' >&2
  exit 1
fi
for file in "$work/app"/{start,rn-host,manifest.json,app.aot,app.bundle.js} "${libs[0]}"; do
  if [[ ! -f $file || -L $file || ! -r $file ]]; then
    echo "Invalid package file: ${file##*/}" >&2
    exit 1
  fi
done
if [[ ! -x $work/app/start || ! -x $work/app/rn-host ]]; then
  echo 'Package is not executable' >&2
  exit 1
fi
chmod 700 "$work/app"
mv --no-copy --update=none-fail -T -- "$work/app" "$dest"
printf 'Installed: %s/start\n' "$dest"
