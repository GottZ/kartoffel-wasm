"""Reference outputs of the upstream G2P model for words that really reach it.

    python3 -I tools/g2p_reference.py UPSTREAM_MODEL_DIR OUT.jsonl [COUNT] [SEED]

Makes COUNT (default 25000) distinct words by altering dictionary words (one
letter replaced, inserted or dropped, two words glued, reversed, a random suffix)
and by random letter strings, keeps only words for which dizione's
Phonemizer.word() would call the model (not known, no derivation, no
contraction), and writes one line per word: {"word", "phones"} with the output of
Model.predict as space-separated phones with stress marks. test/lib/check-g2p.mjs
compares the TypeScript model with these lines.
"""

import json
import random
import sys
from pathlib import Path


def main():
    upstream, out = Path(sys.argv[1]), Path(sys.argv[2])
    count = int(sys.argv[3]) if len(sys.argv) > 3 else 25000
    seed = int(sys.argv[4]) if len(sys.argv) > 4 else 7
    sys.path.insert(0, str(upstream / "src"))
    from dizione import morphology
    from dizione.convert import to_text
    from dizione.engine import Phonemizer

    ph = Phonemizer(directory=upstream / "src" / "dizione" / "built")
    rng = random.Random(seed)
    words = sorted(w for w in ph.lexicon if 3 <= len(w) <= 16 and "'" not in w and "-" not in w)
    letters = "abcdefghijklmnopqrstuvwxyzäöüß"
    common = "eenrstaihudlcgmobwfkzvüpäößjyxq"

    def candidate():
        a = rng.choice(words)
        k = rng.randrange(8)
        if k == 0:
            i = rng.randrange(len(a))
            return a[:i] + rng.choice(common) + a[i + 1:]
        if k == 1:
            i = rng.randrange(len(a) + 1)
            return a[:i] + rng.choice(common) + a[i:]
        if k == 2:
            i = rng.randrange(len(a))
            return a[:i] + a[i + 1:]
        if k == 3:
            return a + rng.choice(words)[: rng.randrange(2, 6)]
        if k == 4:
            return a[::-1]
        if k == 5:
            return "".join(rng.choice(letters) for _ in range(rng.randrange(2, 15)))
        if k == 6:
            i = rng.randrange(len(a))
            j = rng.randrange(len(a))
            b = list(a)
            b[i], b[j] = b[j], b[i]
            return "".join(b) + rng.choice(["", "s", "en", "er", "chen", "ung", "lich"])
        return rng.choice(words)[: rng.randrange(2, 7)] + rng.choice(words)[-rng.randrange(2, 7):]

    seen = set()
    rows = []
    while len(rows) < count:
        w = candidate()
        if w in seen or len(w) < 2:
            continue
        seen.add(w)
        if ph.known(w) is not None or morphology.derive(w, ph.known, ph._compound_part) is not None:
            continue
        rows.append({"word": w, "phones": to_text(ph.model.predict(w))})
    with open(out, "w", encoding="utf-8") as f:
        for row in rows:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")
    print(f"{len(rows)} words that reach the G2P model, seed {seed}", file=sys.stderr)


if __name__ == "__main__":
    main()
