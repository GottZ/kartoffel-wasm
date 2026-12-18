"""Build the German front-end parity corpora (JSON lines: {"id", "text"}).

    python3 tools/make_corpus.py GUTENBERG_DIR LEXICON_TSV OUT_DIR

Writes OUT_DIR/dev.jsonl and OUT_DIR/holdout.jsonl. Both mix sentences from
public-domain German books (Project Gutenberg plain-text files, header and
licence trailer removed) with generated sentences that exercise the text
normalizer: numbers, dates, clock times, currencies, units, abbreviations,
initialisms, domains, symbols, quotes, emojis, other scripts, odd whitespace,
compounds and unknown words, plus empty and very long inputs.

The held-out corpus uses other books and another random seed; it exists so a
port can be checked against text it was not tuned on.
"""

import json
import random
import re
import sys
import unicodedata
from pathlib import Path

DEV_BOOKS = {
    "22367": "Kafka, Die Verwandlung",
    "5323": "Fontane, Effi Briest",
    "2229": "Goethe, Faust I",
    "34811": "Mann, Buddenbrooks",
}
HOLDOUT_BOOKS = {
    "6498": "Schiller, Kabale und Liebe",
    "6079": "Heine, Deutschland. Ein Wintermärchen",
}


def book_text(path):
    raw = path.read_text(encoding="utf-8", errors="replace")
    start = re.search(r"\*\*\* ?START OF (THE|THIS) PROJECT GUTENBERG EBOOK[^\n]*\n", raw)
    end = re.search(r"\*\*\* ?END OF (THE|THIS) PROJECT GUTENBERG EBOOK", raw)
    body = raw[start.end() if start else 0:end.start() if end else len(raw)]
    body = body.replace("\r\n", "\n")
    paragraphs = [re.sub(r"\s+", " ", p).strip() for p in re.split(r"\n\s*\n", body)]
    return [p for p in paragraphs if p]


def sentences(paragraphs):
    out = []
    for p in paragraphs:
        if "gutenberg" in p.lower():
            continue
        for s in re.split(r"(?<=[.!?…])\s+(?=[A-ZÄÖÜ\"»„(])", p):
            s = s.strip()
            if 12 <= len(s) <= 400:
                out.append(s)
    return out


def literature(directory, books, count, rng):
    pool = []
    for number in books:
        path = directory / f"pg{number}.txt"
        pool.extend(sentences(book_text(path)))
    rng.shuffle(pool)
    return pool[:count]


# ---------------------------------------------------------------- generated

NOUNS = ["Haus", "Auto", "Wetter", "Konferenz", "Firma", "Zug", "Rechnung", "Paket", "Server",
         "Projekt", "Sitzung", "Lieferung", "Wohnung", "Brücke", "Messung", "Kartoffel", "Stadt"]
NAMES = ["Anna", "Jürgen", "Müller", "Özdemir", "Schmidt", "Weißmann", "Zoë", "Björn", "Ines"]
CITIES = ["Berlin", "München", "Köln", "Wuppertal", "Düsseldorf", "Görlitz", "Zürich", "Wien"]
MONTH_FORMS = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September",
               "Oktober", "November", "Dezember", "Jan", "Feb", "Mär", "Apr", "Jun", "Jul", "Aug",
               "Sep", "Sept", "Okt", "Nov", "Dez", "januar", "MÄRZ"]
PREPS = ["am", "zum", "vom", "im", "seit", "ab", "den", "dem", "der", "die", "das", "Am", "Seit", ""]
UNITS = ["km", "cm", "mm", "nm", "kg", "mg", "ml", "km/h", "m/s", "°C", "°c", "°F", "°", "Hz", "kHz",
         "MHz", "GHz", "kW", "kWh", "MW", "GW", "KB", "MB", "GB", "TB", "ms", "min", "Std", "Sek",
         "ha", "m²", "m³", "km²", "m", "g", "l", "s", "h", "M", "G", "KM", "Kg"]
CURRENCIES = ["€", "EUR", "$", "USD", "£", "GBP", "CHF", "¥", "JPY"]
ABBRS = ["Dr.", "Prof.", "Hr.", "Fr.", "St.", "Dipl.", "Ing.", "Nr.", "Kap.", "Abs.", "Abb.", "Bd.",
         "Tel.", "ca.", "bzw.", "usw.", "etc.", "vs.", "evtl.", "ggf.", "inkl.", "exkl.", "max.",
         "min.", "vgl.", "sog.", "Mio.", "Mrd.", "Tsd.", "Jh.", "Std.", "Sek.", "Str.", "z.B.",
         "z. B.", "d.h.", "d. h.", "u.a.", "u. a.", "u.U.", "u.v.m.", "i.d.R.", "m.E.", "o.ä.",
         "v. Chr.", "n. Chr.", "Chr.", "Co.", "DR.", "Z.B."]
INITIALISMS = ["ARD", "ZDF", "SPD", "CDU", "EU", "USA", "WHO", "EZB", "BGB", "DSGVO", "GmbH", "AG",
               "PKW", "LKW", "ICE", "ADAC", "TÜV", "KI", "AI", "CPU", "GPU", "RAM", "SSD", "USB",
               "PDF", "URL", "HTTP", "HTML", "API", "LLM", "TTS", "GPS", "SMS", "IBAN", "LED",
               "DNA", "CO2", "H2O", "NASA", "NRW", "DDR", "BMW", "VW", "XYZ", "ABCDE", "ABCDEF",
               "OK", "TV", "lol", "omg", "FAQ", "diy", "fyi", "Lol"]
DOMAINS = ["www.beispiel.de", "https://www.test.com", "http://shop.example.org", "kartoffel.io",
           "datei.pdf", "lied.mp3", "notiz.txt", "daten.json", "seite.html", "skript.py", "app.js",
           "info@example.com", "max.mustermann@example.org", "ftp://server.net", "foo.bar.baz.ch"]
SYMBOLS = ["&", "+", "=", "%", "×", "÷", "±", "©", "§", "°", "≥", "≤", "≠", "≈", "∞", "@", "#", "*",
           "/", "\\", "|", "~", "^", "_", "<", ">", "<lachen>", "<b>fett</b>", "{", "}", "[", "]"]
EMOJIS = ["😀", "👍", "🥔", "❤️", "🇩🇪", "👨‍👩‍👧", "🎉", "✓", "★", "☕"]
FOREIGN = ["Machine Learning", "Feedback", "Meeting", "Weekend", "Croissant", "Rendezvous",
           "Café", "naïve", "Señor", "Smørrebrød", "Ångström", "façade", "Jalapeño", "Œuvre",
           "Straße", "STRASSE", "Fußball", "FUSSBALL", "ẞ", "Ǆemal", "İstanbul", "Москва",
           "Αθήνα", "東京", "١٢٣", "１２３", "ⅻ", "Ⅻ", "½", "²", "e-Mail", "E-Mail", "E-Mails",
           "Podcast", "Bitcoin", "Smartphone", "Downloads", "geht's", "gibt's", "Hans'",
           "Max'", "wie geht’s", "Rock'n'Roll", "o'clock", "KI-Modell", "E-Bike", "Ad-hoc",
           "Baden-Württemberg", "Nord-Ost-Passage", "Kaffee-Ersatz", "Tee-Ei", "x-mal", "A-Team",
           "U-Bahn", "T-Shirt", "3D-Drucker", "100-Meter-Lauf", "Hand­tuch", "Hand\u00adtuch",
           "Fl\u00fcgel", "Flu\u0308gel", "Mu\u0308ller", "e\u0301"]
CLOCKS = ["18:30 Uhr", "18.30 Uhr", "8:05 Uhr", "8:05", "0:00", "24:00", "25:61", "12:00 Uhr",
          "1:15 Uhr", "1:00 Uhr", "23.59 Uhr", "7.5 Uhr", "07:07", "13 Uhr", "halb drei"]
CONNECT = ["Wir treffen uns", "Die Lieferung kommt", "Er sagte", "Laut Bericht", "Sie zahlte",
           "Das Modell braucht", "Heute", "Gestern", "Ab sofort", "Bitte beachten Sie"]


def number_text(rng):
    kind = rng.randrange(12)
    if kind == 0:
        return str(rng.randrange(0, 21))
    if kind == 1:
        return str(rng.randrange(21, 1000))
    if kind == 2:
        return str(rng.randrange(1000, 100000))
    if kind == 3:
        n = rng.randrange(1000, 10**10)
        return f"{n:,}".replace(",", ".")
    if kind == 4:
        return f"{rng.randrange(0, 1000)},{rng.randrange(0, 100):0{rng.choice([1, 2, 3])}d}"
    if kind == 5:
        return "-" + str(rng.randrange(1, 500))
    if kind == 6:
        return f"-{rng.randrange(0, 50)},{rng.randrange(1, 99)}"
    if kind == 7:
        return str(rng.randrange(1100, 2100))
    if kind == 8:
        return str(rng.randrange(10**12, 10**15))
    if kind == 9:
        return "0" + str(rng.randrange(1, 999))
    if kind == 10:
        return f"{rng.randrange(1, 99)}.{rng.randrange(0, 999)}"
    return f"{rng.randrange(1, 20)}/{rng.randrange(2, 9)}"


def generated(rng, count):
    out = []

    def add(text):
        out.append(text)

    while len(out) < count:
        k = rng.randrange(20)
        noun, name, city = rng.choice(NOUNS), rng.choice(NAMES), rng.choice(CITIES)
        if k == 0:
            add(f"{rng.choice(CONNECT)} {rng.choice(PREPS)} {rng.randrange(0, 35)}.{rng.randrange(0, 14)}.{rng.randrange(1890, 2100)} in {city}.")
        elif k == 1:
            year = rng.choice(["", f" {rng.randrange(1100, 2100)}", f" {rng.randrange(10, 99)}"])
            add(f"{rng.choice(CONNECT)} {rng.choice(PREPS)} {rng.randrange(0, 33)}. {rng.choice(MONTH_FORMS)}{rng.choice(['', '.'])}{year} {rng.choice(['wieder', 'in ' + city, ''])}.")
        elif k == 2:
            add(f"{rng.choice(CONNECT)} um {rng.choice(CLOCKS)} am Bahnhof{rng.choice(['.', '!', '?', ''])}")
        elif k == 3:
            n = number_text(rng)
            cur = rng.choice(CURRENCIES)
            add(rng.choice([f"Das kostet {n} {cur}.", f"Das kostet {n}{cur}.", f"Preis: {cur} {n}!",
                            f"Er zahlte {cur}{n} für {rng.choice(NOUNS)}."]))
        elif k == 4:
            add(f"Die Quote liegt bei {number_text(rng)}{rng.choice(['%', ' %', ' Prozent'])} {rng.choice(['mehr', 'weniger', ''])}.")
        elif k == 5:
            n, u = number_text(rng), rng.choice(UNITS)
            add(rng.choice([f"Die Strecke misst {n} {u}.", f"Gemessen: {n}{u}, dann {number_text(rng)} {rng.choice(UNITS)}.",
                            f"Mit {n} {u} pro Tag.", f"{n} {u}"]))
        elif k == 6:
            a = rng.choice(ABBRS)
            add(rng.choice([f"{a} {name} kommt {rng.choice(['heute', 'morgen', 'nicht'])}.",
                            f"Wir brauchen Brot, Milch {a} und {noun}.", f"Siehe {a} {rng.randrange(1, 40)}.",
                            f"Das war {a}", f"{a}, {a}; {a}"]))
        elif k == 7:
            i = rng.choice(INITIALISMS)
            add(rng.choice([f"Die {i} meldet {number_text(rng)} neue Fälle.", f"{i}-Bericht vom {rng.randrange(1, 29)}. {rng.choice(MONTH_FORMS)}",
                            f"Mit {i} und {rng.choice(INITIALISMS)} geht das.", f"{i}"]))
        elif k == 8:
            add(f"Mehr unter {rng.choice(DOMAINS)} oder {rng.choice(DOMAINS)}.")
        elif k == 9:
            s = rng.choice(SYMBOLS)
            add(rng.choice([f"{number_text(rng)} {s} {number_text(rng)}", f"{name} {s} {rng.choice(NAMES)} GmbH",
                            f"Das{s}ist{s}seltsam", f"Text {s}{s} mit Zeichen {s}."]))
        elif k == 10:
            e = rng.choice(EMOJIS)
            add(rng.choice([f"Super {e}", f"{e}{e} Wie geht es dir? {e}", f"{e}", f"Ich mag {noun} {e}!"]))
        elif k == 11:
            f = rng.choice(FOREIGN)
            add(rng.choice([f"Das {f} war gut.", f"{f}", f"Wir lieben {f} und {rng.choice(FOREIGN)}.", f"„{f}“, sagte {name}."]))
        elif k == 12:
            q = rng.choice(["„{}“", "“{}”", "»{}«", "«{}»", "‚{}‘", "'{}'", "\"{}\"", "({})", "[{}]", "{{{}}}", "— {} —", "-- {} --", "{} - {}", "{}...", "{}…", "{}?!", "{}!!!", "...{}"])
            add(q.format(f"{name} wohnt in {city}", f"seit {rng.randrange(1, 30)} Jahren") if q.count("{}") == 2 else q.format(f"{name} wohnt in {city}"))
        elif k == 13:
            ws = rng.choice(["\t", "\n", "\u00a0", "\u202f", "\u2009", "  ", "\r\n", "\u3000", "\u200b", "\x1c", "\ufeff", "\u2028"])
            add(f"Das{ws}ist{ws}{noun}{ws}Nr.{ws}{rng.randrange(1, 9)}.")
        elif k == 14:
            word = "".join(rng.choice("abcdefghijklmnopqrstuvwxyzäöüß") for _ in range(rng.randrange(2, 14)))
            add(rng.choice([word, word.capitalize(), word.upper(), f"Das {word} ist {word}er als {word}en."]))
        elif k == 15:
            a, b = rng.randrange(1, 3000), rng.randrange(1, 3000)
            add(rng.choice([f"Von {a}-{b} geöffnet.", f"{a} – {b}", f"Seiten {a}—{b}", f"Im Jahr {rng.randrange(1000, 2100)} und seit {rng.randrange(1000, 2100)}.",
                            f"Zwischen {rng.randrange(1100, 2099)} und {rng.randrange(1100, 2099)}", f"Ende {rng.randrange(1100, 2099)} kam es anders."]))
        elif k == 16:
            add(f"Der {rng.randrange(1, 1200)}. {rng.choice(['Platz', 'Versuch', 'Tag', 'Mann'])} ging an {name}, {rng.choice(['dem', 'einem', 'die', ''])} {rng.randrange(1, 40)}. Sieger.")
        elif k == 17:
            add(rng.choice(["1/2 Liter", "1/3 davon", "2/3 der Leute", "1/4 Stunde", "3/4 Takt", "11/2", "1/22"]) + rng.choice([".", "", "!"]))
        elif k == 18:
            add(f"{rng.choice(['ICH', 'Ich', 'ich'])} {rng.choice(['WILL', 'will'])} {rng.choice(['DAS', 'das'])} {noun.upper() if rng.random() < .5 else noun.lower()} {rng.choice(['JETZT', 'jetzt', 'Jetzt'])}!")
        else:
            add(f"{name}s {noun} hat {number_text(rng)} Teile, {number_text(rng)} davon defekt; Ersatz kostet {number_text(rng)} €.")
    return out


def word_salad(lexicon_words, rng, count):
    """Unknown words: compounds, inflections and mangled spellings of dictionary words."""
    out = []
    suffixes = ["ung", "ungen", "heit", "keit", "lich", "isch", "chen", "lein", "bar", "er", "en", "es",
                "schaft", "innen", "ige", "s", "n", "t", "st", "e", "'s"]
    fugen = ["", "s", "es", "n", "en", "er", "e"]
    while len(out) < count:
        words = []
        for _ in range(rng.randrange(1, 6)):
            a, b = rng.choice(lexicon_words), rng.choice(lexicon_words)
            k = rng.randrange(5)
            if k == 0:
                w = a + rng.choice(fugen) + b
            elif k == 1:
                w = a + rng.choice(suffixes)
            elif k == 2:
                i = rng.randrange(len(a))
                w = a[:i] + rng.choice("aeiouäöürlnst") + a[i + 1:]
            elif k == 3:
                w = a + rng.choice(fugen) + b + rng.choice(fugen) + rng.choice(lexicon_words)
            else:
                w = a[::-1]
            words.append(w.capitalize() if rng.random() < 0.4 else w)
        out.append(" ".join(words) + rng.choice([".", "", "?", "!", ","]))
    return out


SPECIAL = [
    "", " ", "\n\t ", ".", "...", "!?", "—", "😀", "🥔🥔🥔", "123", "0", "-0", "§", "%", "&", "@",
    "a", "A", "ß", "ẞ", "x", "Ä", "ö", "h", "I", "y", "q.", "'s", "''", "\"\"", "( )", "„“",
    "\u0301", "e\u0301", "\u00ad", "\u200b", "\ufeff", "\x00", "\x07Hallo\x07", "Hallo\x00Welt",
    "Москва", "東京タワー", "ᚠᚢᚦ", "𝔉𝔯𝔞𝔨𝔱𝔲𝔯", "ＡＢＣ", "ｈａｌｌｏ", "Ⅻ", "②", "¼", "x²", "H₂O",
    "Ich", "ich.", "Ja!", "Nein?", "OK", "Ok", "ok", "USA", "Usa", "usa", "Dr.", "dr", "Nr. 5",
    "z.B.", "Z.B.", "d.h.", "Co.", "St. Pauli", "3. Mai", "am 3. Mai 2024", "1. 2. 3.", "1.2.3",
    "01.01.2000", "31.12.1999", "32.13.2000", "0.0.0000", "29.02.2024", "1.1.1", "12:00", "24:00",
    "99:99", "12.30", "12.30 Uhr", "€", "€€", "5€", "5 €", "€5", "5,5 €", "5,50€", "5,05 €", "5,005 €",
    "1.000.000 €", "1.000,00 €", "100%", "100 %", "-5 %", "3,5 %", "0,5", "-0,5", "3,14159",
    "1,0", "007", "1.5", "1.50", "10.000", "1.0000", "2024", "1984", "1000", "999999999999",
    "1000000000000", "12345678901234567890", "-", "--", "---", "a - b", "a-b", "a--b", "1-2", "1 - 2",
    "km", "5 km", "5km", "5 km/h", "5km/h", "20 °C", "20°C", "20°", "-20 °C", "1 m", "1 g", "1 l",
    "1 s", "1 h", "1 min", "1 Min.", "1 kWh", "2 kWh", "1 Minute", "100 m²", "100 m2",
    "1/2", "1/3", "2/3", "1/4", "3/4", "1/5", "www.de", "http://", "https://www.beispiel.de/pfad?x=1",
    "post@example.net", "a.b.c.d", "Nr.1", "Hallo.Welt", "Hallo,Welt", "Hallo!Welt", "Hallo ,  Welt .",
    "geht's", "geht’s", "Geht's?", "'Hallo'", "‚Hallo‘", "«Hallo»", "»Hallo«", "<Hallo>", "<>",
    "<haha> Das war lustig <lacht>", "Tabs\tund\tZeilen\numbrüche\r\nhier", "Viele     Leerzeichen",
    "ALLES GROSS GESCHRIEBEN", "alles klein geschrieben", "mIsChMaSch", "ÄÖÜ äöü ß", "ÄRGER", "Ärger",
    "Straße", "STRASSE", "Maßstab", "MASSSTAB", "Fluß", "Fluss", "Schifffahrt", "Schiffahrt",
    "Donaudampfschifffahrtsgesellschaftskapitän", "Rindfleischetikettierungsüberwachungsaufgabenübertragungsgesetz",
    "Hottentottenstrottertrottelmutterattentäter", "Kartoffelsalat", "Kartoffelsalatrezept",
    "Bundesverfassungsgericht", "Kraftfahrzeughaftpflichtversicherung", "Sicherheitsmaßnahme",
    "Krankenhausverwaltung", "Arbeitsplatzbeschreibung", "Tee-Ei", "See-Elefant", "Kaffee-Ersatz",
    "Rock'n'Roll", "Ad-hoc-Meeting", "E-Mail-Adresse", "KI-gestützte Text-zu-Sprache-Synthese",
    "Das ist ein Test.", "Das ist ein Test", "das ist ein test", "Ist das ein Test?", "Test! Test! Test!",
    "Er sagte: \"Nein.\"", "Er sagte: „Nein.“", "Und dann… nichts.", "Und dann... nichts.",
    "Und dann. . . nichts.", "(Klammer)", "[Klammer]", "{Klammer}", "Frage;Antwort:Ende",
]


def very_long(rng, pool):
    parts = []
    while sum(len(p) for p in parts) < 6000:
        parts.append(rng.choice(pool))
    return " ".join(parts)


def main():
    gutenberg, lexicon, out_dir = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
    out_dir.mkdir(parents=True, exist_ok=True)
    words = [line.split("\t", 1)[0] for line in lexicon.read_text(encoding="utf-8").splitlines() if line]
    words = [w for w in words if 3 <= len(w) <= 14 and "'" not in w and "-" not in w]

    for name, books, seed, lit_n, gen_n, salad_n in (
        ("dev", DEV_BOOKS, 20261217, 1500, 900, 300),
        ("holdout", HOLDOUT_BOOKS, 4242, 500, 400, 120),
    ):
        rng = random.Random(seed)
        lit = literature(gutenberg, books, lit_n, rng)
        gen = generated(rng, gen_n)
        salad = word_salad(words, rng, salad_n)
        rows = []
        if name == "dev":
            rows += SPECIAL
        rows += lit + gen + salad
        rows.append(very_long(rng, lit))
        rows.append(very_long(rng, gen))
        rows.append(unicodedata.normalize("NFD", very_long(rng, lit)[:3000]))
        with open(out_dir / f"{name}.jsonl", "w", encoding="utf-8") as f:
            for i, text in enumerate(rows):
                f.write(json.dumps({"id": f"{name}-{i:05d}", "text": text}, ensure_ascii=False) + "\n")
        print(name, len(rows), "texts")


if __name__ == "__main__":
    main()
