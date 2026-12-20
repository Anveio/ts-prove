"""Measure added source tokens in an exported, verified production suite.

Use Python 3.10+ and tiktoken 0.14.0. Pass the output of
bun run corpus:prove --out .proofs/production, or the unpacked production/ folder.
"""
import argparse
import csv
import io
import json
import re
import subprocess
from pathlib import Path
from statistics import median

import tiktoken

HERE = Path(__file__).resolve().parent
BENCH = HERE.parent
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("proofs", type=Path, nargs="?", default=BENCH.parent / ".proofs/production")
parser.add_argument("--record", action="store_true", help="replace all published measurements")
parser.add_argument("--context", action="store_true", help="also process the pinned source files via Bun")
args = parser.parse_args()


def read(path):
    return path.read_text(encoding="utf-8")


def publish(name, text):
    target = HERE / name
    if args.record:
        target.write_bytes(text.encode())
    if read(target) != text:
        raise SystemExit(f"{name} has changed. Review the export and reproduce with --record.")


def measure():
    encoder = tiktoken.get_encoding("o200k_base")
    proof = json.loads(read(args.proofs / "checks.json"))
    reference = json.loads(read(BENCH / "corpus/proofs.json"))
    assert proof["records"] == reference["records"]
    edits = json.loads(read(args.proofs / "comments.json"))
    rattle = read(args.proofs / "main.rt")
    assert rattle == read(BENCH / "corpus/translated.rt")
    functions = rattle.strip().split("\n\n")
    assert "\nfn main(" in functions.pop()
    remaining = {}
    for i, fn in enumerate(functions):
        name = f"verified{i}"
        assert re.match(r"#\[total\]\npub fn " + name + r"\(", fn)
        remaining[name] = len(encoder.encode(fn))

    rows = []
    for record, edit in zip(proof["records"], edits, strict=True):
        src = edit["source"]
        link = f"https://github.com/{src['repo']}/blob/{src['sha']}/{src['path']}#L{edit['line']}"
        assert record["source"] == link and record["sha256"] == src["hash"]
        [comment] = edit["comments"]
        for tag in ("requires", "ensures"):
            assert comment.count("@" + tag) == len(record[tag])
            assert all(f"@{tag} {term}" in comment for term in record[tag])
        native = record.get("translation")
        rows.append((record["id"], len(record["ensures"]), len(encoder.encode(comment)),
                     native, remaining.pop(native) if native else None, link))
    assert not remaining and len(rows) == proof["total"]["bodies"]
    if args.context or args.record:
        measure_files(encoder, edits, proof)
    return rows


def measure_files(encoder, edits, proof):
    remaining = {r["id"]: (r, e["comments"]) for r, e in zip(proof["records"], edits, strict=True)}
    stream = subprocess.run(["bun", "bench/tokens/patches.ts"], cwd=BENCH.parent,
                            stdout=subprocess.PIPE, check=True)
    out = io.StringIO()
    table = csv.writer(out, lineterminator="\n")
    table.writerow(["file", "bodies", "before_tokens", "after_tokens", "delta", "separate_comments", "source"])
    before = after = bodies = files = 0
    # Split on ASCII newlines only. Unicode separators can occur in JS strings.
    for line in stream.stdout.split(b"\n"):
        if not line:
            continue
        pair = json.loads(line)
        standalone = 0
        for edit in pair["edits"]:
            record, comments = remaining.pop(edit["id"])
            assert record["annotatedSha256"] == edit["sha256"] and comments == edit["comments"]
            assert record["source"].split("#L")[0] == pair["url"]
            standalone += sum(len(encoder.encode(c)) for c in comments)
        a, b = (len(encoder.encode_ordinary(pair[k])) for k in ("before", "after"))
        table.writerow([pair["file"], len(pair["edits"]), a, b, b - a, standalone, pair["url"]])
        before += a
        after += b
        bodies += len(pair["edits"])
        files += 1
    assert not remaining and files == proof["total"]["files"] and bodies == proof["total"]["bodies"]
    publish("files.csv", out.getvalue())
    print(files, "complete files,", before, "before,", after, "after,", after - before, "added")


def chart(rows):
    sizes = sorted(row[2] for row in rows)
    paired = [row for row in rows if row[3]]
    labels = {
        "vscode/sizeOf": "VS Code · QR size",
        "next/getStaleTimeMs": "Next.js · stale time",
        "remotion/clampFrameToCompositionRange": "Remotion · frame clamp",
        "reactspring/clamp": "React Spring · clamp",
        "vscode/clamp": "VS Code · editor clamp",
    }
    ts = sum(row[2] for row in paired)
    rt = sum(row[4] for row in paired)
    green, blue, muted = "#7be3ba", "#91beff", "#c0ccda"
    svg = [
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 940 642" role="img" aria-labelledby="title desc">',
        '<title id="title">Source tokens for production contracts</title>',
        f'<desc id="desc">{len(rows)} comments total {sum(sizes):,} tokens. Median {median(sizes)}. '
        f'The {len(paired)} matching unsigned translations have {ts} comment tokens and {rt} generated Rattle tokens.</desc>',
        '<rect width="940" height="642" rx="16" fill="#101e2b"/>',
        '<g font-family="system-ui, sans-serif" fill="#f7faff">',
    ]

    def label(x, y, text, size=15, color="#f7faff", weight=450, align="start"):
        svg.append(f'<text x="{x}" y="{y}" fill="{color}" font-size="{size}" '
                   f'font-weight="{weight}" text-anchor="{align}">{text}</text>')

    def bar(x, y, width, height, color):
        svg.append(f'<rect x="{x:.1f}" y="{y:.1f}" width="{width:.1f}" height="{height:.1f}" rx="2" fill="{color}"/>')

    label(36, 46, "How much source did the proofs add?", 27, weight=650)
    label(36, 79, f'{len(rows)} functions   /   {sum(row[1] for row in rows)} postconditions   /   '
          f'{sum(sizes):,} tokens in new comments', 17, muted)
    label(36, 114, f'Median {median(sizes)} tokens', 16, green, 600)
    label(904, 114, "One bar per function, sorted by comment length", 14, muted, align="end")
    for i, value in enumerate(sizes):
        height = 91 * value / max(sizes)
        step = 868 / len(sizes)
        bar(36 + step * i, 217 - height, step - 2.2, height, green)
    label(36, 240, f'{min(sizes)} tokens', 14, muted)
    label(904, 240, f'{max(sizes)} tokens', 14, muted, align="end")
    bar(36, 260, 868, 1, "#415363")
    label(36, 297, f'The {len(paired)} functions with native Rattle translations', 21, weight=620)
    bar(36, 315, 13, 13, green)
    label(57, 327, f'{ts} added comment tokens', 15, green)
    bar(324, 315, 13, 13, blue)
    label(345, 327, f'{rt} generated Rattle tokens', 15, blue)
    scale = 566 / max(max(row[2], row[4]) for row in paired)
    for i, row in enumerate(paired):
        top = 350 + 46 * i
        label(36, top + 21, labels[row[0]], 15, weight=550)
        for dy, value, color in [(0, row[2], green), (16, row[4], blue)]:
            width = value * scale
            bar(252, top + dy, width, 12, color)
            label(round(261 + width), top + dy + 11, value, 13, color, 600)
    label(36, 609, "o200k_base  ·  Each inserted comment or generated function counted separately. Agent usage is unmeasured.", 14, muted)
    return "\n".join(svg + ["</g>", "</svg>", ""])


rows = measure()
output = io.StringIO()
writer = csv.writer(output, lineterminator="\n")
writer.writerow(["case", "postconditions", "added_comment_tokens", "rattle_function", "generated_rattle_tokens", "source"])
writer.writerows(rows)
publish("comments.csv", output.getvalue())
publish("source-size.svg", chart(rows))
print(len(rows), "cases,", sum(row[2] for row in rows), "added tokens,", median(row[2] for row in rows), "median")
