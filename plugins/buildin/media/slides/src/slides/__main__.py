"""CLI: new | apply | show | export. Prints one JSON object; exit 2 on a rule violation."""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from . import deck as model


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="slides")
    sub = parser.add_subparsers(dest="command", required=True)
    for name in ("new", "apply", "show", "export"):
        sub.add_parser(name).add_argument("deck", type=Path)
    sub.choices["new"].add_argument("--title", required=True)
    apply = sub.choices["apply"]
    apply.add_argument("ops", type=Path, help="JSON list of ops, or - for stdin")
    apply.add_argument("--actor", choices=model.ACTORS, default="agent")
    apply.add_argument("--base-version", type=int)
    sub.choices["export"].add_argument("out", type=Path)
    args = parser.parse_args(argv)
    try:
        if args.command == "new":
            if args.deck.exists():
                raise model.DeckError(f"{args.deck} already exists")
            result = model.new_deck(args.title)
            model.save(args.deck, result)
        elif args.command == "apply":
            raw = sys.stdin.read() if str(args.ops) == "-" else args.ops.read_text(encoding="utf-8")
            result = model.apply(args.deck, json.loads(raw), args.actor, args.base_version)
        elif args.command == "show":
            result = model.load(args.deck)
            for slide in result["slides"]:
                for element in slide["elements"]:
                    element.pop("layers", None)
        else:
            from .export import export
            result = export(model.load(args.deck), args.deck, args.out)
    except (model.DeckError, json.JSONDecodeError, OSError) as exc:
        print(json.dumps({"error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 2
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
