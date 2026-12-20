"""Measure inserted source, not model API usage. Run after bun run demo --record."""
import csv
import json
import re
from pathlib import Path

import tiktoken

HERE = Path(__file__).resolve().parent
encoder = tiktoken.get_encoding("o200k_base")


def tokens(text):
    return len(encoder.encode(text))


results = json.loads((HERE / "results.json").read_text())["rows"]
edits = {x["id"]: x["comments"] for x in json.loads((HERE / "comments.json").read_text())}
rattle = (HERE / "generated.rt").read_text().strip().split("\n\n")
# Native order is fixed in native.ts. Skip the sample, self-check and main.
names = {"typescript-2014": "TypeScript (2014)", "vscode-u32": "VS Code",
         "three-u32": "Three.js", "date-fns": "date-fns"}
data = []
index = 1
for row in results:
    if not row["nativePaths"]:
        continue
    key = row["id"]
    assert len(edits[key]) == len(row["names"])
    assert sum(len(x.encode()) for x in edits[key]) == row["addedBytes"]
    delta = sum(tokens(c) for c in edits[key])
    translated = 0
    for _ in row["names"]:
        assert re.search(r"^pub fn verified" + str(index) + r"\(", rattle[index], re.MULTILINE)
        translated += tokens(rattle[index])
        index += 1
    data.append((names[key], len(row["names"]), delta, translated))
assert index == len(rattle) - 2
total = tuple(sum(row[i] for row in data) for i in range(1, 4))
with (HERE / "source-tokens.csv").open("w", newline="") as f:
    writer = csv.writer(f, lineterminator="\n")
    writer.writerow(["project", "functions", "added_comment_tokens", "generated_rattle_tokens"])
    writer.writerows(data)
    writer.writerow(["Total", *total])

svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 920 466" role="img" aria-labelledby="title desc">',
    '<title id="title">Source tokens for five production functions</title>',
    f'<desc id="desc">Inserted contracts total {total[1]} tokens. Generated Rattle functions total {total[2]}. This measures source size only.</desc>',
    '<rect width="920" height="466" rx="16" fill="#101c2b"/>',
    '<g font-family="system-ui, sans-serif" fill="#f4f7fe">',
    '<text x="36" y="45" font-size="25" font-weight="650">How much code changes for a proof?</text>',
    '<text x="36" y="74" font-size="15" fill="#b8c9db">5 production functions · 20 postconditions · o200k_base source tokens</text>',
]
colors = ["#57d5b2", "#8fb5ff"]
for i, label in enumerate(["Added contract comments", "Generated Rattle functions"]):
    x = 36 + i * 300
    svg.append(f'<rect x="{x}" y="99" width="14" height="14" rx="2" fill="{colors[i]}"/>')
    svg.append(f'<text x="{x+23}" y="111" font-size="15">{label}</text>')
for i, (label, count, delta, translated) in enumerate(data):
    y = 139 + 61 * i
    svg.append(f'<text x="36" y="{y+23}" font-size="16" font-weight="550">{label}</text>')
    for j, value in enumerate([delta, translated]):
        width = 3.45 * value
        top = y + 22 * j
        svg.append(f'<rect x="202" y="{top}" width="{width:.1f}" height="15" rx="3" fill="{colors[j]}"/>')
        svg.append(f'<text x="{213+width:.1f}" y="{top+13}" font-size="14">{value}</text>')
svg += [
    '<path d="M36 390H884" stroke="#41536a"/>',
    f'<text x="36" y="420" font-size="18" font-weight="600">Total     {total[1]} comment tokens     /     {total[2]} Rattle tokens</text>',
    '<text x="36" y="446" font-size="14" fill="#b8c9db">Excludes existing TypeScript, drivers, proof files, prompts, retries and tool output.</text>',
    '</g></svg>'
]
(HERE / "source-tokens.svg").write_text("\n".join(svg) + "\n")
print(*total)
