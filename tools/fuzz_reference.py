"""Random texts aimed at the normalizer, with the Python front end's answers.

    python3 -I tools/fuzz_reference.py UPSTREAM_MODEL_DIR OUT.jsonl [COUNT] [SEED]

Glues random fragments: numbers in several digit scripts, dates, clock times,
currencies, units, percentages, abbreviations, web addresses, month names and
other case-insensitive keywords in odd spellings (ſ, K, İ, ı, ẞ, Ä), quotes,
dashes, tags, emojis, combining marks, unusual whitespace and words. Each output
line holds {"id", "text", "normalized", "clauses", "ids", "stress"} or "error"
fields from Normalizer.normalize, Normalizer.clauses and tiny_voca's phonemize;
test/lib/check-fuzz.mjs compares the TypeScript port with them.
"""

import json
import random
import sys
import unicodedata
from pathlib import Path

DIGITS = ["0123456789", "٠١٢٣٤٥٦٧٨٩", "０１２３４５６７８９", "०१२३४५६७८९", "𝟎𝟏𝟐𝟑𝟒𝟓𝟔𝟕𝟖𝟗", "߀߁߂߃߄߅߆߇߈߉"]
SPACES = [" ", " ", " ", "  ", "\t", "\n", "\u00a0", "\u202f", "\u2009", "\u3000", "\u2028", "\x1c", "\x1f", "\x85", "\u200b", "\ufeff", "\r\n", ""]
WORDS = ["Haus", "das", "ist", "war", "Kartoffel", "geht's", "Straße", "STRASSE", "August", "Band", "Weg", "Daten",
         "Hinweg", "Kosten", "Modern", "Tenor", "Rast", "über", "für", "E-Mail", "KI-Modell", "Tee-Ei", "x-mal",
         "Rock'n'Roll", "o'clock", "Hans'", "lol", "OMG", "Fyi", "ARD", "GmbH", "TÜV", "XYZ", "ABCDEF", "bzw",
         "Krankenhausverwaltung", "Donaudampfschifffahrt", "qwrtz", "Pfft", "Zoë", "Café", "naïve", "Ångström",
         "İstanbul", "Москва", "東京", "ẞ", "Ǆemal", "Flu\u0308gel", "e\u0301", "😀", "🇩🇪", "👨‍👩‍👧", "a", "B", "y",
         "Ich", "ICH", "kann", "sind", "haben", "wird", "Sankt", "Uhr", "Jahr", "Jahren", "seit", "bis", "um",
         "zwischen", "Ende", "Anfang", "Mitte", "am", "im", "vom", "zum", "den", "dem", "der", "die", "einem", "ein"]
KEYWORDS = ["Januar", "Februar", "März", "MÄRZ", "mär", "Mai", "Juni", "Juli", "August", "Sept", "Sep", "Okt", "Dez",
            "Uhr", "Jahr", "seit", "Ende", "Mitte", "am", "im", "zum", "einem", "eine", "der", "die", "das", "www",
            "http", "https", "info", "json", "com", "de", "html", "csv", "mp3", "Chr", "Co", "km", "kWh", "km/h",
            "°C", "m²", "Std", "Sek", "min", "ms", "GB", "EUR", "USD", "CHF", "JPY", "Prof", "Dr", "Nr", "usw", "ca"]
ODD = {"s": ["ſ", "S"], "k": ["K", "K"], "i": ["İ", "ı", "I"], "ß": ["ẞ"], "ä": ["Ä"], "a": ["A"], "e": ["E"], "m": ["M"], "c": ["C"]}
PUNCT = [".", ",", "!", "?", ";", ":", "…", "...", "—", "–", "-", "--", " - ", "'", "’", "„", "“", "\"", "«", "»", "(", ")",
         "[", "]", "{", "}", "/", "\\", "&", "+", "=", "%", "×", "÷", "±", "©", "§", "°", "≥", "≤", "≠", "≈", "∞", "€", "$",
         "£", "¥", "@", "#", "*", "<", ">", "<lachen>", "<b>", "</b>", "_", "\u00ad", "\u0301", "²", "½"]


def digits(rng, n):
    script = rng.choice(DIGITS) if rng.random() < 0.25 else DIGITS[0]
    return "".join(rng.choice(script) for _ in range(n))


def odd(rng, word):
    if rng.random() < 0.6:
        return word if rng.random() < 0.5 else rng.choice([word.lower(), word.upper(), word.capitalize()])
    return "".join(rng.choice(ODD[c.lower()]) if c.lower() in ODD and rng.random() < 0.35 else c for c in word)


def number(rng):
    k = rng.randrange(9)
    if k == 0:
        return digits(rng, rng.randrange(1, 5))
    if k == 1:
        return digits(rng, rng.randrange(1, 4)) + "".join("." + digits(rng, 3) for _ in range(rng.randrange(1, 4)))
    if k == 2:
        return digits(rng, rng.randrange(1, 4)) + "," + digits(rng, rng.randrange(1, 4))
    if k == 3:
        return "-" + digits(rng, rng.randrange(1, 4))
    if k == 4:
        return digits(rng, rng.randrange(1, 3)) + "." + digits(rng, rng.randrange(1, 3)) + "." + digits(rng, rng.choice([2, 4]))
    if k == 5:
        return digits(rng, rng.randrange(1, 3)) + rng.choice([":", "."]) + digits(rng, 2)
    if k == 6:
        return digits(rng, rng.randrange(1, 3)) + "/" + digits(rng, 1)
    if k == 7:
        return digits(rng, rng.randrange(10, 22))
    return digits(rng, rng.randrange(1, 4)) + rng.choice(["-", "—", "–", " - "]) + digits(rng, rng.randrange(1, 5))


def fragment(rng):
    k = rng.randrange(10)
    if k < 3:
        return number(rng)
    if k < 5:
        return odd(rng, rng.choice(KEYWORDS))
    if k < 7:
        return rng.choice(WORDS)
    if k < 9:
        return rng.choice(PUNCT)
    host = rng.choice(["beispiel", "test", "a-b_c", "Müller", "x1"])
    return rng.choice(["", "www.", "https://", "http://www."]) + host + "." + odd(rng, rng.choice(["de", "com", "info", "json", "pdf", "mp3", "html", "io", "xyz"]))


def text(rng):
    parts = []
    for _ in range(rng.randrange(1, 14)):
        parts.append(fragment(rng))
        parts.append(rng.choice(SPACES) if rng.random() < 0.8 else "")
    s = "".join(parts)
    if rng.random() < 0.05:
        s = unicodedata.normalize("NFD", s)
    return s


def main():
    upstream, out = Path(sys.argv[1]), Path(sys.argv[2])
    count = int(sys.argv[3]) if len(sys.argv) > 3 else 20000
    seed = int(sys.argv[4]) if len(sys.argv) > 4 else 11
    sys.path.insert(0, str(upstream / "src"))
    import dizione
    from tiny_voca import text as tv_text

    tv_text.set_frontend("own")
    normalizer = dizione.default().normalizer
    rng = random.Random(seed)
    with open(out, "w", encoding="utf-8") as f:
        for i in range(count):
            t = text(rng)
            row = {"id": f"fuzz-{i:05d}", "text": t}
            try:
                row["normalized"] = normalizer.normalize(t)
                row["clauses"] = [[True, v] if p else [False, [list(x) for x in v]] for p, v in normalizer.clauses(t)]
            except Exception as error:  # noqa: BLE001 - record what Python does
                row["normalizeError"] = type(error).__name__ + ":" + str(error)
            try:
                ph = tv_text.phonemize(t)
                row["ids"], row["stress"] = list(ph.ids), list(ph.stress)
            except tv_text.NothingToPronounce:
                row["error"] = "nothing"
            except ValueError as error:
                row["error"] = "empty" if "must not be empty" in str(error) else "value:" + str(error)
            except Exception as error:  # noqa: BLE001
                row["error"] = type(error).__name__ + ":" + str(error)
            f.write(json.dumps(row, ensure_ascii=False) + "\n")
    print(f"{count} texts, seed {seed}", file=sys.stderr)


if __name__ == "__main__":
    main()
