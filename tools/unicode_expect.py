"""Python's answers for every code point, for test/lib/check-unicode.mjs.

    python3 -I tools/unicode_expect.py OUT_DIR

Writes OUT_DIR/flags.bin (two bytes per code point 0..0x10FFFF: flags
1 str.isspace, 2 str.isalpha, 4 isalnum() or "_", 8 isdecimal, 16 category Cn;
then the decimal value or 255) and OUT_DIR/strings.json with
unicodedata.normalize("NFC") of every single code point that it changes, of
random combining sequences (including characters Unicode 15.0 does not have yet),
and str.lower() / str.upper() of the characters re.IGNORECASE relates to the
letters the normalizer's case-insensitive patterns use.
"""

import json
import random
import re
import sys
import unicodedata
from pathlib import Path


def main():
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    flags = bytearray(2 * 0x110000)
    nfc_single = []
    for cp in range(0x110000):
        ch = chr(cp)
        f = 0
        if ch.isspace():
            f |= 1
        if ch.isalpha():
            f |= 2
        if ch.isalnum() or ch == "_":
            f |= 4
        if ch.isdecimal():
            f |= 8
        if unicodedata.category(ch) == "Cn":
            f |= 16
        flags[2 * cp] = f
        flags[2 * cp + 1] = unicodedata.decimal(ch, 255)
        if 0xD800 <= cp <= 0xDFFF:
            continue
        n = unicodedata.normalize("NFC", ch)
        if n != ch:
            nfc_single.append([cp, n])
    (out / "flags.bin").write_bytes(bytes(flags))

    rng = random.Random(15)
    marks = [cp for cp in range(0x110000) if unicodedata.combining(chr(cp))]
    composed = [cp for cp in range(0x110000) if unicodedata.decomposition(chr(cp)) and not unicodedata.decomposition(chr(cp)).startswith("<")]
    bases = [ord(c) for c in "aeiouAEIOUnNcCsSzZgGkKyYwW"] + [0x1100, 0x1161, 0x11A8, 0xAC00, 0x0915, 0x0B47, 0x0DD9, 0x1025, 0x1B05, 0x11131]
    newer = list(range(0x16D40, 0x16D7A)) + list(range(0x11380, 0x113E3)) + list(range(0x10D40, 0x10D90)) + list(range(0x16100, 0x1613A))
    sequences = []
    for _ in range(20000):
        parts = []
        for _ in range(rng.randrange(1, 8)):
            pool = rng.choice([bases, marks, composed, newer, marks])
            parts.append(chr(rng.choice(pool)))
        s = "".join(parts)
        sequences.append([s, unicodedata.normalize("NFC", s)])

    any_low = re.compile("[\\x00-\\xff]", re.IGNORECASE)
    related = sorted({cp for cp in range(0x110000) if any_low.fullmatch(chr(cp))})
    cases = [[cp, chr(cp).lower(), chr(cp).upper()] for cp in related]
    (out / "strings.json").write_text(json.dumps({"nfcSingle": nfc_single, "nfcSequences": sequences, "cases": cases}, ensure_ascii=True), encoding="utf-8")
    print(f"{len(nfc_single)} single NFC changes, {len(sequences)} sequences, {len(cases)} case mappings", file=sys.stderr)


if __name__ == "__main__":
    main()
