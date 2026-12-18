"""Reference token sequences from the original Python front end.

    python3 -I tools/reference_frontend.py UPSTREAM_MODEL_DIR CORPUS.jsonl OUT.jsonl

Runs tiny_voca.text.phonemize (front end "own" = dizione), exactly the call
KartoffelTinyVocaV6.synthesize makes, and writes one line per text:
{"id", "ids", "stress"} or {"id", "error": "empty" | "nothing" | "<other>"}.
"""

import json
import sys
import time
from pathlib import Path


def main():
    upstream, corpus, out = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
    sys.path.insert(0, str(upstream / "src"))
    from tiny_voca import text as tv_text

    tv_text.set_frontend("own")
    rows = [json.loads(line) for line in corpus.read_text(encoding="utf-8").split("\n") if line]
    started = time.perf_counter()
    tv_text.phonemize("Hallo.")
    loaded = time.perf_counter() - started
    started = time.perf_counter()
    with open(out, "w", encoding="utf-8") as f:
        for row in rows:
            try:
                ph = tv_text.phonemize(row["text"])
                rec = {"id": row["id"], "ids": list(ph.ids), "stress": list(ph.stress)}
            except tv_text.NothingToPronounce:
                rec = {"id": row["id"], "error": "nothing"}
            except ValueError as error:
                kind = "empty" if "must not be empty" in str(error) else "nothing" if "nothing to pronounce" in str(error) else "value:" + str(error)
                rec = {"id": row["id"], "error": kind}
            except Exception as error:  # noqa: BLE001 - the reference records every outcome
                rec = {"id": row["id"], "error": type(error).__name__ + ":" + str(error)}
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")
    print(f"{len(rows)} texts, load {loaded:.2f} s, phonemize {time.perf_counter() - started:.2f} s", file=sys.stderr)


if __name__ == "__main__":
    main()
