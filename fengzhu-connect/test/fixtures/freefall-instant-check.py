"""Compare khLink editor preflight with Freefall's own instant command parser.

Run with a trusted Freefall distribution's bundled Python, in isolated mode:
  python.exe -I -B freefall-instant-check.py [path-to-extracted-connector]

Only synthetic strings are used. No native window, account, model or microphone.
"""
from itertools import product
import json
from pathlib import Path
import subprocess
import sys

from freefall import instant


def samples():
    starts = ("", "  ", "please ", "Hey Freefall, ", "can you ", "Could you please ", "Freefall,  ")
    verbs = ("type ", "TyPe ", "type\u00a0", "TYPE   ")
    values = (
        "28", '"28"', "“28”", "'28'", "明天", "北京in京", '"text with ., punctuation!"',
        "the title", "28 into that box", "a message for him", "28 then press enter",
        "two words", "some text", "don't", "abc@domain.invalid", "🙂", "42.5", "THE 上",
        "🔴", "A 张", "股票池", "会话1", "hello, world", "汉字 and 文", "“abc xyz!”",
        "theory", "a_b", "x@y", '"tomorrow, please"', "this is good", "1-2-3",
        "please call", "我的 the abc", "18-1 插件",
    )
    endings = ("", ".", "!", " please", ", please.", ",   please!", "   ")
    for parts in product(starts, verbs, values, endings):
        yield "".join(parts)
    yield from (
        "type a reply to Anna", "type 28\nthen click", "please press enter", "点输入框，写入28",
        "type", "prototype 28", "type...", "scroll down",
    )


PREFLIGHT = """
const { FreefallSession } = require(process.argv[1]);
const texts = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
const session = new FreefallSession({
  read: async () => ({ mode: 'background', app: 'TestEditor' }),
  run: () => { throw Error('preflight should not start a client'); },
});
(async () => {
  await session.update('frame', undefined, undefined, () => true);
  const { token } = session.describe();
  const results = texts.map(text => session.literalTarget(token, text) === 'TestEditor');
  session.close();
  process.stdout.write(JSON.stringify(results));
})().catch(error => { console.error(error); process.exitCode = 1; });
"""


def compare(root):
    texts = list(samples())
    expected = [getattr(instant.match(text), "kind", None) == "type" for text in texts]
    output = subprocess.check_output(
        ["node", "-e", PREFLIGHT, str(root / "src/freefall.js")],
        input=json.dumps(texts).encode("ascii"), timeout=30,
    )
    observed = json.loads(output)
    if len(observed) != len(texts) or not 0 < sum(expected) < len(texts):
        raise AssertionError("Incomplete classification")
    errors = [i for i in range(len(texts)) if expected[i] != observed[i]]
    print(f"cases={len(texts)} type={sum(expected)} mismatches={len(errors)}")
    for index in errors[:5]:
        print(f"{ascii(texts[index])} expected={expected[index]} observed={observed[index]}")
    return int(bool(errors))


if __name__ == "__main__":
    connector = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parents[2]
    sys.exit(compare(connector.resolve(strict=True)))
