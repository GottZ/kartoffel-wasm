"""Build the data files of the browser text front end from the upstream dizione package.

    python3 -I tools/build_frontend_data.py UPSTREAM_MODEL_DIR OUT_DIR

Reads UPSTREAM_MODEL_DIR/src/dizione (data/*.txt, built/lexicon.tsv,
built/case_lexicon.tsv, built/g2p.npz, built/g2p.json) through the upstream
code itself, so every table is parsed exactly as the Python front end parses it,
and writes three files to OUT_DIR:

lexicon.bin  -- the pronunciation dictionary (built/lexicon.tsv)
    All integers little-endian.
    offset  size  field
         0     8  magic b"KTVLEX01"
         8     4  u32 count N (number of entries)
        12     4  u32 block size B (front-coding restart interval)
        16     4  u32 total bytes of section D (key suffix bytes)
        20     4  u32 total bytes of section E (phone codes)
        24     4  u32 number of phones (56) -- the phone code alphabet below
        28        sections, back to back, no padding:
                  A  u8[N]  shared prefix length with the previous key
                            (0 for every entry i with i % B == 0)
                  B  u8[N]  key suffix length in bytes
                  C  u8[N]  number of phones of the pronunciation
                  D         key suffixes, concatenated (Latin-1, one byte per char)
                  E         phone codes, concatenated, one byte per phone:
                            code = phone index | stress << 6, phone index into the
                            56 phones of dizione.symbols.PHONES (consonants, then
                            vowels), stress 0 none, 1 primary, 2 secondary
    Keys are sorted by byte value (= code point order) and consist only of
    [a-zäöüß'-]; the script aborts otherwise. Key i is the first A[i] bytes of
    key i-1 followed by its B[i] suffix bytes. Lengths instead of offsets keep
    the file regular for gzip; a reader sums them once at load time to get the
    start of every block, binary-searches the block heads (full keys) and scans
    at most B-1 entries within the block.

g2p.bin  -- the BiGRU-CTC letter-to-phone model (built/g2p.npz + g2p.json)
    offset  size  field
         0     8  magic b"KTVG2P01"
         8     4  u32 byte length H of the JSON header
        12     H  ASCII JSON {"settings": <g2p.json>, "tensors": [{"name", "shape",
                  "offset"}...]}, padded with spaces so 12 + H is a multiple of 4;
                  "offset" counts float32 values from the start of the data
      12+H        float32 little-endian data of all tensors, row-major, in the
                  order of "tensors"

tables.json  -- everything else, as UTF-8 JSON (see build_tables): the symbol
    inventory, function words, exceptions, letter names, case lexicon,
    abbreviations, units, web endings and chat expansions as the upstream
    Normalizer and Phonemizer hold them, pronunciations written as space-separated
    phones with stress marks (dizione.convert.to_text), plus the Unicode facts of
    the Python that runs this script (str.isspace / isalpha / isalnum, decimal
    digits, unassigned code points, re.IGNORECASE equivalents), so the TypeScript
    port behaves like this Python and not like the Unicode version of a browser.

The script ends with a round trip: it reads lexicon.bin back with an
independent reader (sequential decode and a lookup of every key through the
block search), g2p.bin tensor by tensor, and tables.json, and compares
everything with what the upstream code loaded.

Only the standard library and numpy are used. Run it with the Python the
reference outputs come from (CPython 3.12, Unicode 15.0.0).
"""

import gzip
import json
import os
import re
import struct
import sys
import unicodedata
from pathlib import Path

import numpy as np

LEXICON_MAGIC = b"KTVLEX01"
G2P_MAGIC = b"KTVG2P01"
BLOCK = 32
KEY_CHARS = re.compile(r"[a-zäöüß'-]+")
TABLES_FORMAT = 1


def fail(message):
    print(f"build_frontend_data: {message}", file=sys.stderr)
    raise SystemExit(1)


def load_upstream(model_dir):
    for name in ("DIZIONE_DATA", "DIZIONE_OVERRIDES"):
        if os.environ.get(name):
            fail(f"unset {name}: the browser front end has no user overrides or other data directory")
    src = model_dir / "src"
    if not (src / "dizione" / "engine.py").exists():
        fail(f"{src / 'dizione'} is not the upstream dizione package")
    sys.path.insert(0, str(src))
    import dizione  # noqa: E402  (upstream package, imported from the given directory)
    from dizione import convert, symbols
    from dizione.engine import Phonemizer
    from tiny_voca import text as tv_text

    built = src / "dizione" / "built"
    phonemizer = Phonemizer(directory=built)
    return dizione, convert, symbols, tv_text, phonemizer, built


# ---------------------------------------------------------------- lexicon

def phone_code(phones_index, phone, stress):
    return phones_index[phone] | (stress << 6)


def build_lexicon(lexicon, convert, symbols):
    phones_index = {phone: i for i, phone in enumerate(symbols.PHONES)}
    if len(phones_index) != 56:
        fail(f"expected 56 phones, found {len(phones_index)}")
    keys = sorted(lexicon)
    prefix, suffix_len, value_len = bytearray(), bytearray(), bytearray()
    suffixes, values = bytearray(), bytearray()
    previous = b""
    for i, key in enumerate(keys):
        if not KEY_CHARS.fullmatch(key):
            fail(f"lexicon key {key!r} has characters outside [a-zäöüß'-]")
        raw = key.encode("latin-1")
        if len(raw) > 255:
            fail(f"lexicon key {key!r} is longer than 255 bytes")
        phones = convert.from_text(lexicon[key])
        if len(phones) > 255:
            fail(f"pronunciation of {key!r} has more than 255 phones")
        shared = 0
        if i % BLOCK:
            limit = min(len(previous), len(raw))
            while shared < limit and previous[shared] == raw[shared]:
                shared += 1
        prefix.append(shared)
        suffix_len.append(len(raw) - shared)
        suffixes += raw[shared:]
        value_len.append(len(phones))
        values += bytes(phone_code(phones_index, phone, stress) for phone, stress in phones)
        previous = raw
    header = LEXICON_MAGIC + struct.pack("<5I", len(keys), BLOCK, len(suffixes), len(values), len(phones_index))
    return bytes(header + prefix + suffix_len + value_len + suffixes + values)


class LexiconReader:
    """Independent reader of lexicon.bin, used for the round trip."""

    def __init__(self, data, phones):
        if data[:8] != LEXICON_MAGIC:
            raise ValueError("bad magic")
        self.n, self.block, suffix_total, value_total, phone_count = struct.unpack_from("<5I", data, 8)
        if phone_count != len(phones):
            raise ValueError("phone alphabet size differs")
        n = self.n
        base = 28
        self.prefix = data[base:base + n]
        self.suffix_len = data[base + n:base + 2 * n]
        self.value_len = data[base + 2 * n:base + 3 * n]
        start = base + 3 * n
        self.suffixes = data[start:start + suffix_total]
        self.values = data[start + suffix_total:start + suffix_total + value_total]
        if start + suffix_total + value_total != len(data):
            raise ValueError("size mismatch")
        self.phones = phones
        self.block_key, self.block_value = [], []
        key_offset = value_offset = 0
        for i in range(n):
            if i % self.block == 0:
                if self.prefix[i]:
                    raise ValueError("block head with a shared prefix")
                self.block_key.append(key_offset)
                self.block_value.append(value_offset)
            key_offset += self.suffix_len[i]
            value_offset += self.value_len[i]

    def _decode(self, codes):
        return tuple((self.phones[c & 63], c >> 6) for c in codes)

    def entries(self):
        key, k, v = b"", 0, 0
        for i in range(self.n):
            key = key[:self.prefix[i]] + self.suffixes[k:k + self.suffix_len[i]]
            k += self.suffix_len[i]
            yield key.decode("latin-1"), self._decode(self.values[v:v + self.value_len[i]])
            v += self.value_len[i]

    def _head(self, b):
        i = b * self.block
        o = self.block_key[b]
        return self.suffixes[o:o + self.suffix_len[i]]

    def get(self, word):
        try:
            target = word.encode("latin-1")
        except UnicodeEncodeError:
            return None
        lo, hi = 0, len(self.block_key) - 1
        if hi < 0 or target < self._head(0):
            return None
        while lo < hi:
            mid = (lo + hi + 1) // 2
            if self._head(mid) <= target:
                lo = mid
            else:
                hi = mid - 1
        i = lo * self.block
        end = min(i + self.block, self.n)
        k, v, key = self.block_key[lo], self.block_value[lo], b""
        while i < end:
            key = key[:self.prefix[i]] + self.suffixes[k:k + self.suffix_len[i]]
            k += self.suffix_len[i]
            if key == target:
                return self._decode(self.values[v:v + self.value_len[i]])
            if key > target:
                return None
            v += self.value_len[i]
            i += 1
        return None


# ---------------------------------------------------------------- g2p

def build_g2p(built):
    settings = json.loads((built / "g2p.json").read_text(encoding="utf-8"))
    tensors, chunks, offset = [], [], 0
    with np.load(built / "g2p.npz") as arrays:
        for name in arrays.files:
            array = arrays[name]
            if array.dtype != np.float32:
                fail(f"g2p tensor {name} is {array.dtype}, not float32")
            tensors.append({"name": name, "shape": list(array.shape), "offset": offset})
            chunks.append(np.ascontiguousarray(array).astype("<f4").tobytes())
            offset += int(array.size)
    # ASCII JSON (non-ASCII as \u escapes), so a reader needs no UTF-8 decoder
    header = json.dumps({"settings": settings, "tensors": tensors}, ensure_ascii=True, separators=(",", ":")).encode("ascii")
    header += b" " * ((-(12 + len(header))) % 4)
    return G2P_MAGIC + struct.pack("<I", len(header)) + header + b"".join(chunks)


def read_g2p(data):
    if data[:8] != G2P_MAGIC:
        raise ValueError("bad magic")
    (length,) = struct.unpack_from("<I", data, 8)
    header = json.loads(data[12:12 + length].decode("utf-8"))
    start = 12 + length
    out = {}
    for tensor in header["tensors"]:
        size = int(np.prod(tensor["shape"])) if tensor["shape"] else 1
        begin = start + 4 * tensor["offset"]
        out[tensor["name"]] = np.frombuffer(data, dtype="<f4", count=size, offset=begin).reshape(tensor["shape"])
    return header["settings"], out


# ---------------------------------------------------------------- unicode

def ranges(predicate):
    out, start = [], None
    for cp in range(0x110001):
        inside = cp < 0x110000 and predicate(cp)
        if inside and start is None:
            start = cp
        elif not inside and start is not None:
            out += [start, cp - 1]
            start = None
    return out


def unicode_tables():
    """Python's own character facts, checked against its re module."""
    space = re.compile(r"\s")
    word = re.compile(r"\w")
    digit = re.compile(r"\d")
    for cp in range(0x110000):
        ch = chr(cp)
        if bool(space.fullmatch(ch)) != ch.isspace():
            fail(f"re \\s and str.isspace differ at U+{cp:04X}")
        if bool(word.fullmatch(ch)) != (ch.isalnum() or ch == "_"):
            fail(f"re \\w and str.isalnum differ at U+{cp:04X}")
        if bool(digit.fullmatch(ch)) != ch.isdecimal():
            fail(f"re \\d and str.isdecimal differ at U+{cp:04X}")
    decimal_starts = [cp for cp in range(0x110000) if unicodedata.decimal(chr(cp), -1) == 0]
    for start in decimal_starts:
        if any(unicodedata.decimal(chr(start + i), -1) != i for i in range(10)):
            fail(f"decimal digits from U+{start:04X} are not ten in a row")
    if len(decimal_starts) * 10 != sum(1 for cp in range(0x110000) if chr(cp).isdecimal()):
        fail("decimal digits outside the runs of ten")
    # re.IGNORECASE: every code point that matches a literal below U+0100 (the
    # case-insensitive patterns use ASCII, äöüß, °, ² and ³ only; pyre.ts refuses others)
    domain = 0x100
    any_low = re.compile("[\\x00-\\xff]", re.IGNORECASE)
    candidates = [cp for cp in range(0x110000) if any_low.fullmatch(chr(cp))]
    ignore_case = {}
    for cp in range(domain):
        literal = re.compile(re.escape(chr(cp)), re.IGNORECASE)
        same = [x for x in candidates if literal.fullmatch(chr(x))]
        if same != [cp]:
            ignore_case[str(cp)] = same
    return {
        "python": sys.version.split()[0],
        "version": unicodedata.unidata_version,
        "space": ranges(lambda cp: chr(cp).isspace()),
        "alpha": ranges(lambda cp: chr(cp).isalpha()),
        "word": ranges(lambda cp: chr(cp).isalnum() or cp == 0x5F),
        "decimalStarts": decimal_starts,
        "unassigned": ranges(lambda cp: unicodedata.category(chr(cp)) == "Cn"),
        "ignoreCaseDomain": domain,
        "ignoreCase": ignore_case,
    }


# ---------------------------------------------------------------- tables

def build_tables(phonemizer, convert, symbols, tv_text, built):
    to_text = convert.to_text
    if tuple(tv_text.SYMBOLS) != tuple(symbols.SYMBOLS):
        fail("tiny_voca and dizione symbol inventories differ")
    if phonemizer.overrides or phonemizer.names:
        # names() only matters for multi-word overrides, which pieces() never reads
        if phonemizer.overrides:
            fail("unexpected user overrides")
    normalizer = phonemizer.normalizer
    case_lexicon = []
    for raw, text in phonemizer.case_lexicon.items():
        case_lexicon.append([raw, to_text(convert.from_text(text))])
    model = phonemizer.model
    return {
        "format": TABLES_FORMAT,
        "symbols": list(symbols.SYMBOLS),
        "phones": list(symbols.PHONES),
        "vowels": list(symbols.VOWELS),
        "functionWords": [[word, cls, to_text(form), None if final is None else to_text(final)]
                          for word, (cls, form, final) in phonemizer.functions.items()],
        "exceptions": [[word, to_text(phones)] for word, (_, phones) in phonemizer.exceptions.items()],
        "letters": [[letter, to_text(phones)] for letter, phones in phonemizer.letters.items()],
        "caseLexicon": case_lexicon,
        "abbreviations": [[abbr, when, expansion] for abbr, (when, expansion) in normalizer.abbreviations.items()],
        "units": [[unit, sg, pl] for unit, (sg, pl) in normalizer.units.items()],
        "exactUnits": [[unit, sg, pl] for unit, (sg, pl) in normalizer.exact_units.items()],
        "endings": [[ending, mode] for ending, mode in normalizer.endings.items()],
        "chat": [[word, value] for word, value in normalizer.chat.items()],
        "g2pLetters": model.settings["letters"] if model is not None else None,
        "unicode": unicode_tables(),
    }


def check_tables(tables, phonemizer, convert):
    def phones(text):
        return convert.from_text(text)

    def same(name, mine, theirs):
        if mine != theirs:
            fail(f"round trip: table {name} differs")

    same("functionWords", {w: (c, phones(f), None if g is None else phones(g)) for w, c, f, g in tables["functionWords"]},
         phonemizer.functions)
    same("exceptions", {w: ("phones", phones(p)) for w, p in tables["exceptions"]}, phonemizer.exceptions)
    same("letters", {w: phones(p) for w, p in tables["letters"]}, phonemizer.letters)
    same("caseLexicon", {w: phones(p) for w, p in tables["caseLexicon"]},
         {k: convert.from_text(v) for k, v in phonemizer.case_lexicon.items()})
    n = phonemizer.normalizer
    same("abbreviations", {a: (w, e) for a, w, e in tables["abbreviations"]}, n.abbreviations)
    same("units", [(u, (s, p)) for u, s, p in tables["units"]], list(n.units.items()))
    same("exactUnits", [(u, (s, p)) for u, s, p in tables["exactUnits"]], list(n.exact_units.items()))
    same("endings", [tuple(e) for e in tables["endings"]], list(n.endings.items()))
    same("chat", [tuple(c) for c in tables["chat"]], list(n.chat.items()))
    same("g2pLetters", tables["g2pLetters"], phonemizer.model.settings["letters"])


def gzip_size(data):
    return len(gzip.compress(data, compresslevel=9, mtime=0))


def main():
    if len(sys.argv) != 3:
        print(__doc__.split("\n\n")[0], file=sys.stderr)
        raise SystemExit(2)
    model_dir, out_dir = Path(sys.argv[1]), Path(sys.argv[2])
    dizione, convert, symbols, tv_text, phonemizer, built = load_upstream(model_dir)
    if unicodedata.unidata_version != "15.0.0":
        print(f"warning: this Python has Unicode {unicodedata.unidata_version}; the reference used 15.0.0", file=sys.stderr)
    out_dir.mkdir(parents=True, exist_ok=True)

    lexicon_bytes = build_lexicon(phonemizer.lexicon, convert, symbols)
    g2p_bytes = build_g2p(built)
    tables = build_tables(phonemizer, convert, symbols, tv_text, built)
    tables_bytes = (json.dumps(tables, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")

    # round trip, from the bytes as written
    reader = LexiconReader(lexicon_bytes, tuple(symbols.PHONES))
    if reader.n != len(phonemizer.lexicon):
        fail("lexicon entry count differs")
    seen = 0
    for key, phones in reader.entries():
        if key not in phonemizer.lexicon:
            fail(f"round trip: unknown key {key!r}")
        if convert.from_text(phonemizer.lexicon[key]) != phones:
            fail(f"round trip: sequential read of {key!r} differs")
        seen += 1
    if seen != len(phonemizer.lexicon):
        fail("round trip: sequential read count differs")
    for key, text in phonemizer.lexicon.items():
        if reader.get(key) != convert.from_text(text):
            fail(f"round trip: lookup of {key!r} differs")
    for probe in ("", "a" * 80, "zzzzzzzz", "\u00e4\u00e4\u00e4x", "aa\u0100", "'", "-"):
        if (reader.get(probe) is not None) != (probe in phonemizer.lexicon):
            fail(f"round trip: probe {probe!r} answered wrongly")
    settings, weights = read_g2p(g2p_bytes)
    if settings != phonemizer.model.settings or set(weights) != set(phonemizer.model.weights):
        fail("round trip: g2p settings or tensor names differ")
    for name, array in phonemizer.model.weights.items():
        if weights[name].shape != array.shape or not np.array_equal(weights[name], array):
            fail(f"round trip: g2p tensor {name} differs")
    check_tables(json.loads(tables_bytes.decode("utf-8")), phonemizer, convert)

    for name, data in (("lexicon.bin", lexicon_bytes), ("g2p.bin", g2p_bytes), ("tables.json", tables_bytes)):
        (out_dir / name).write_bytes(data)
        print(f"{name:12} {len(data):>10} bytes  gzip -9 {gzip_size(data):>9} bytes")
    print(f"round trip ok: {reader.n} lexicon entries (sequential and by lookup), "
          f"{len(weights)} g2p tensors, tables; Python {sys.version.split()[0]}, Unicode {unicodedata.unidata_version}")


if __name__ == "__main__":
    main()
