js=$FB_DESKTOP/js
mkdir -p "$js"
cp js/{package.json,bun.lock} "$js/"
(cd "$js" && bun install --frozen-lockfile --ignore-scripts)
