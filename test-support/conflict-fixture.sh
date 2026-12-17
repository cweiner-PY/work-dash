#!/usr/bin/env bash
set -euo pipefail

if [ $# -ne 1 ]; then
  echo "usage: $0 <empty-dir>" >&2
  exit 2
fi

root="$(mkdir -p "$1" && cd "$1" && pwd)"
if [ -n "$(ls -A "$root")" ]; then
  echo "$root is not empty" >&2
  exit 2
fi

export GIT_AUTHOR_NAME=fixture GIT_AUTHOR_EMAIL=fixture@example.com
export GIT_COMMITTER_NAME=fixture GIT_COMMITTER_EMAIL=fixture@example.com

git init -q --bare -b master "$root/origin.git"
seed="$root/seed"
git clone -q "$root/origin.git" "$seed" 2>/dev/null
cd "$seed"

mkdir -p src apps/migrations/src/migrations scripts
cat > package.json <<'JSON'
{
  "name": "conflict-fixture",
  "private": true,
  "scripts": {
    "build": "node scripts/check.js",
    "type-check": "node scripts/check.js"
  }
}
JSON
cat > scripts/check.js <<'JS'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const walk = (dir) => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name)
  return statSync(path).isDirectory() ? walk(path) : [path]
})
const broken = walk('src').concat(walk('apps')).filter((path) => /^(<{7}|>{7}|={7})/m.test(readFileSync(path, 'utf8')))
if (broken.length) {
  console.error(`conflict markers in ${broken.join(', ')}`)
  process.exit(1)
}
console.log('ok')
JS
cat > src/filter.ts <<'TS'
export function filterReviews(reviews: { status: string }[]) {
  return reviews.filter((review) => review.status === 'open')
}
TS
cat > src/legacy.ts <<'TS'
export const legacyLabel = 'Reviews'
TS
cat > apps/migrations/src/migrations/index.ts <<'TS'
export const migrations = [
  '0411-add-review-index',
]
TS
git add -A && git commit -qm "base" && git push -q origin master

git checkout -qb ts-conflict
cat > src/filter.ts <<'TS'
export function filterReviews(reviews: { status: string; archived: boolean }[]) {
  return reviews.filter((review) => review.status === 'open' && !review.archived)
}
TS
git commit -qam "hide archived reviews" && git push -q origin ts-conflict

git checkout -q master && git checkout -qb migration-collision
printf "export const up = 'add goal index'\n" > apps/migrations/src/migrations/0412-add-goal-index.ts
sed -i '' "s/  '0411-add-review-index',/  '0411-add-review-index',\n  '0412-add-goal-index',/" apps/migrations/src/migrations/index.ts
git add -A && git commit -qm "add goal index migration" && git push -q origin migration-collision

git checkout -q master && git checkout -qb deleted-file
printf "export const legacyLabel = 'Performance reviews'\n" > src/legacy.ts
git commit -qam "rename the legacy label" && git push -q origin deleted-file

git checkout -q master
cat > src/filter.ts <<'TS'
export function filterReviews(items: { status: string }[]) {
  return items.filter((item) => item.status === 'open')
}
TS
printf "export const up = 'add review flag'\n" > apps/migrations/src/migrations/0412-add-review-flag.ts
sed -i '' "s/  '0411-add-review-index',/  '0411-add-review-index',\n  '0412-add-review-flag',/" apps/migrations/src/migrations/index.ts
git rm -q src/legacy.ts
git add -A && git commit -qm "rename param, add review flag migration, drop legacy label" && git push -q origin master

for branch in ts-conflict migration-collision deleted-file; do
  git clone -q "$root/origin.git" "$root/$branch" 2>/dev/null
  cd "$root/$branch"
  git checkout -q --detach "origin/$branch"
  git merge -q origin/master --no-edit >/dev/null 2>&1 || true
  echo "$branch: $(git diff --name-only --diff-filter=U | tr '\n' ' ')"
done
rm -rf "$seed"
