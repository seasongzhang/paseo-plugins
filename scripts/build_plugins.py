#!/usr/bin/env python3
"""Run each plugin's manifest `build` commands inside this monorepo's subdirectories.

Paseo directory-source install/reload does NOT run manifest build steps, so run this
before `paseo plugin reload <id>`. Usage: scripts/build_plugins.py [plugin-id ...]
"""
import json
import os
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def main() -> int:
    wanted = set(sys.argv[1:])
    found = 0
    for name in sorted(os.listdir(ROOT)):
        d = os.path.join(ROOT, name)
        manifest = os.path.join(d, "paseo-plugin.json")
        if not os.path.isfile(manifest):
            continue
        m = json.load(open(manifest, encoding="utf-8"))
        pid = m.get("id", name)
        if wanted and pid not in wanted and name not in wanted:
            continue
        found += 1
        steps = m.get("build") or []
        if any("build-client.mjs" in " ".join(c) for c in steps):
            # Managed-install-only step: it writes index.client.ts, which shadows index.client.tsx
            # in a directory-source checkout (Paseo compiles the source directly there).
            steps = [c for c in steps if not ("build-client.mjs" in " ".join(c) and "--install" in c)]
            print(f"[{pid}] (skipping build-client.mjs --install: directory source compiles from source)")
        for cmd in steps:
            # Directory-source mode compiles the client from source and resolves type
            # imports from devDependencies (better-paseo imports @getpaseo/client), so
            # install dev dependencies too: drop --omit=dev from npm ci.
            cmd = [a for a in cmd if a != "--omit=dev"]
            print(f"[{pid}] $ {' '.join(cmd)}", flush=True)
            r = subprocess.run(cmd, cwd=d)
            if r.returncode != 0:
                print(f"[{pid}] build FAILED (exit {r.returncode})", file=sys.stderr)
                return r.returncode
        if not m.get("build"):
            print(f"[{pid}] no build step")
    if wanted and not found:
        print("no matching plugin", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
