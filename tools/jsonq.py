#!/usr/bin/env python3
"""Read-only JSON query helper for job sessions (instead of ad-hoc `python -c` one-liners).

Never writes anything: it reads one JSON file (or stdin with "-") and prints the selected value.

    python3 tools/jsonq.py <file> [path] [--keys] [--len] [--raw] [--compact] [--max-chars N]

path: dot/bracket form, e.g.  clips   clips[0].src   clips.0.src   clips[*].start   captions.style.font
      [*] (or .*) maps the rest of the path over every item of a list (or every value of an object).
      Negative indexes and slices work: clips[-1]  clips[2:5].
--keys      the keys of an object (or the indexes of a list)
--len       the length of a list / object / string
--raw       print strings without JSON quotes
--compact   one-line JSON (default: indented)
--max-chars cut the output after N characters (default 20000; 0 = no limit)

Errors print {"ok": false, "error": "..."} and exit with status 1.
"""
import argparse
import json
import re
import sys

TOKEN = re.compile(r"\[(-?\d*:-?\d*|-?\d+|\*)\]|\.?([^.\[\]]+)")


def parse_path(expr):
    """'clips[0].src' -> ['clips', 0, 'src'];  'a[*].b' -> ['a', '*', 'b'];  slices -> slice objects."""
    expr = (expr or "").strip()
    if expr in ("", ".", "$"):
        return []
    if expr.startswith("$"):
        expr = expr[1:]
    parts, pos = [], 0
    while pos < len(expr):
        m = TOKEN.match(expr, pos)
        if not m or m.end() == pos:
            raise ValueError(f"bad path near '{expr[pos:]}'")
        br, name = m.group(1), m.group(2)
        if br is not None:
            if br == "*":
                parts.append("*")
            elif ":" in br:
                a, b = br.split(":", 1)
                parts.append(slice(int(a) if a else None, int(b) if b else None))
            else:
                parts.append(int(br))
        elif name == "*":
            parts.append("*")
        elif re.fullmatch(r"-?\d+", name):
            parts.append(int(name))
        else:
            parts.append(name)
        pos = m.end()
    return parts


def select(value, parts, where="$"):
    if not parts:
        return value
    head, rest = parts[0], parts[1:]
    if head == "*":
        if isinstance(value, list):
            return [select(v, rest, f"{where}[{i}]") for i, v in enumerate(value)]
        if isinstance(value, dict):
            return {k: select(v, rest, f"{where}.{k}") for k, v in value.items()}
        raise KeyError(f"{where} is not a list or object")
    if isinstance(head, slice):
        if not isinstance(value, list):
            raise KeyError(f"{where} is not a list")
        return select(value[head], rest, f"{where}[slice]")
    if isinstance(head, int):
        if isinstance(value, list):
            try:
                return select(value[head], rest, f"{where}[{head}]")
            except IndexError:
                raise KeyError(f"{where}[{head}] is out of range (length {len(value)})") from None
        if isinstance(value, dict) and str(head) in value:
            return select(value[str(head)], rest, f"{where}.{head}")
        raise KeyError(f"{where} has no item {head}")
    if isinstance(value, dict):
        if head not in value:
            keys = ", ".join(list(value)[:20])
            raise KeyError(f"{where} has no key '{head}' (keys: {keys})")
        return select(value[head], rest, f"{where}.{head}")
    raise KeyError(f"{where} is not an object (cannot take '{head}')")


def fail(msg):
    print(json.dumps({"ok": False, "error": msg}))
    sys.exit(1)


def main(argv=None):
    ap = argparse.ArgumentParser(description="Read-only JSON query (prints a value from a JSON file).")
    ap.add_argument("file", help="JSON file, or - for stdin")
    ap.add_argument("path", nargs="?", default="", help="e.g. clips[0].src, clips[*].start (default: whole file)")
    ap.add_argument("--keys", action="store_true")
    ap.add_argument("--len", action="store_true")
    ap.add_argument("--raw", action="store_true")
    ap.add_argument("--compact", action="store_true")
    ap.add_argument("--max-chars", type=int, default=20000)
    a = ap.parse_args(argv)
    try:
        if a.file == "-":
            data = json.load(sys.stdin)
        else:
            with open(a.file, "r", encoding="utf-8") as f:
                data = json.load(f)
    except FileNotFoundError:
        fail(f"file not found: {a.file}")
    except json.JSONDecodeError as e:
        fail(f"{a.file} is not valid JSON: {e}")
    try:
        value = select(data, parse_path(a.path))
    except (KeyError, ValueError) as e:
        fail(str(e.args[0] if e.args else e))
    if a.keys:
        if isinstance(value, dict):
            value = list(value.keys())
        elif isinstance(value, list):
            value = list(range(len(value)))
        else:
            fail("--keys needs an object or a list")
    if a.len:
        if not isinstance(value, (list, dict, str)):
            fail("--len needs a list, object or string")
        value = len(value)
    if a.raw and isinstance(value, str):
        out = value
    else:
        out = json.dumps(value, ensure_ascii=False, separators=(",", ":") if a.compact else None, indent=None if a.compact else 2)
    if a.max_chars and len(out) > a.max_chars:
        out = out[: a.max_chars] + f"\n... (cut at {a.max_chars} characters; narrow the path or raise --max-chars)"
    print(out)


if __name__ == "__main__":
    main()
