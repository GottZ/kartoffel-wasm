// Symbol inventory of Kartoffel-TinyVoca-v0.6 (dizione.symbols / tiny_voca.text).
// The order is the model's token id order and must never change.

export const PAD = '<pad>';
export const BOS = '<bos>';
export const EOS = '<eos>';
export const SP = '<sp>';
export const UNK = '<unk>';

export const SPECIALS: readonly string[] = [PAD, BOS, EOS, SP, UNK];
export const PUNCTUATION: readonly string[] = [',', '.', '?', '!', ';', ':', '"', "'", '(', ')', '\u2014', '\u2026'];
export const CONSONANTS: readonly string[] = [
  'p', 'b', 't', 'd', 'k', '\u0261',
  'f', 'v', 's', 'z', '\u0283', '\u0292', '\u00e7', 'x', 'h',
  'pf', 'ts', 't\u0283', 'd\u0292',
  'm', 'n', '\u014b',
  'l', '\u0281', 'j', 'w',
];
export const VOWELS: readonly string[] = [
  'a', '\u025b', '\u026a', '\u0254', '\u028a', '\u028f', '\u0153',
  'a\u02d0', 'e\u02d0', '\u025b\u02d0', 'i\u02d0', 'o\u02d0', 'u\u02d0', 'y\u02d0', '\u00f8\u02d0',
  'e', 'i', 'o', 'u', 'y', '\u00f8',
  '\u0259', '\u0250',
  'a\u026a', 'a\u028a', '\u0254\u026a',
  '\u0251\u0303', '\u025b\u0303', '\u0254\u0303', '\u0153\u0303',
];
export const PHONES: readonly string[] = [...CONSONANTS, ...VOWELS];
export const SYMBOLS: readonly string[] = Object.freeze([...SPECIALS, ...PUNCTUATION, ...PHONES]);

export const SYMBOL_ID: ReadonlyMap<string, number> = new Map(SYMBOLS.map((s, i) => [s, i]));
export const BOS_ID = 1;
export const EOS_ID = 2;
export const SP_ID = 3;
export const UNK_ID = 4;
/** Token id of PHONES[0]; phone index p has token id PHONE_BASE + p. */
export const PHONE_BASE = SPECIALS.length + PUNCTUATION.length;

/**
 * A phone with its stress as one small integer, the same byte code lexicon.bin uses:
 * phone index (0..55 into PHONES) | stress << 6 (0 none, 1 primary, 2 secondary).
 */
export type Phone = number;

export const phoneIndex = (code: Phone): number => code & 63;
export const stressOf = (code: Phone): number => code >> 6;
export const withStress = (code: Phone, stress: number): Phone => (code & 63) | (stress << 6);
/** Vowels follow the 26 consonants in PHONES. */
export const isVowelIndex = (index: number): boolean => index >= CONSONANTS.length;
export const isVowel = (code: Phone): boolean => (code & 63) >= CONSONANTS.length;

const PHONE_INDEX: ReadonlyMap<string, number> = new Map(PHONES.map((p, i) => [p, i]));
export const SCHWA = PHONE_INDEX.get('\u0259')!;
export const VOCALIC_R = PHONE_INDEX.get('\u0250')!;

export function phoneIndexOf(phone: string): number | undefined {
  return PHONE_INDEX.get(phone);
}

/** dizione.convert.from_text: "ʃ t ʁ ˈaː s ə" -> phone codes; throws like the original. */
export function fromText(text: string, isSpace: (cp: number) => boolean): Phone[] {
  const out: Phone[] = [];
  for (const unit of pySplit(text, isSpace)) {
    const first = unit.codePointAt(0)!;
    const stress = first === 0x2c8 ? 1 : first === 0x2cc ? 2 : 0;
    const phone = stress ? unit.slice(1) : unit;
    const index = PHONE_INDEX.get(phone);
    if (index === undefined) throw new Error(`${JSON.stringify(phone)} is not a phone of the German inventory`);
    if (stress && !isVowelIndex(index)) throw new Error(`stress mark on the consonant ${JSON.stringify(phone)}`);
    out.push(index | (stress << 6));
  }
  return out;
}

/** str.split() without arguments: split at runs of Python whitespace, drop empty parts. */
export function pySplit(text: string, isSpace: (cp: number) => boolean): string[] {
  const out: string[] = [];
  let start = -1;
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i)!;
    const width = cp > 0xffff ? 2 : 1;
    if (isSpace(cp)) {
      if (start >= 0) out.push(text.slice(start, i));
      start = -1;
    } else if (start < 0) {
      start = i;
    }
    i += width;
  }
  if (start >= 0) out.push(text.slice(start));
  return out;
}
