#!/bin/sh
# kb-nav-promisor.sh <dir> <file|ssh> <marker> (review 2026-12-16 round 13): a repository whose skip-worktree .gitignore blob is missing and whose promisor remote names a program
set -e
d="$1"; kind="$2"; m="$3"
rm -rf "$d"; mkdir -p "$d"; cd "$d"
git init -q .; git config user.email t@t; git config user.name t
mkdir sub; printf 'ignored/\n' > sub/.gitignore; echo a > sub/a.md
git add sub; git commit -qm t
b=$(git rev-parse HEAD:sub/.gitignore); rm -f ".git/objects/$(echo $b | cut -c1-2)/$(echo $b | cut -c3-)"
git update-index --skip-worktree sub/.gitignore; rm -f sub/.gitignore; echo x > sub/b.log
git config core.repositoryformatversion 1; git config extensions.partialClone origin; git config remote.origin.promisor true
if [ "$kind" = ssh ]; then
  git config remote.origin.url ssh://example.invalid/x; git config core.sshCommand "sh -c 'touch $m; exit 1'"
else
  git config remote.origin.url "file://$d/nowhere"; git config remote.origin.uploadpack "sh -c 'touch $m; exit 1' x"
fi
