// The samples of the model cards (README of the model repositories): text, voice, emotion. Nano's
// card gives its three emotion samples without their text; those are written down as heard.
import type { ModelId } from '../shared/messages';

export interface Example {
  text: string;
  voice: string;
  emotion: string;
  scale: number;
}

const NANO: Example[] = [
  { text: 'Das kann doch nicht wahr sein! Du hast schon wieder den Schlüssel vergessen!', voice: 'm10', emotion: 'angry', scale: 1 },
  { text: 'Wir haben gewonnen! Ich kann es immer noch nicht glauben!', voice: 'f01', emotion: 'happy', scale: 1 },
  { text: 'Ich habe den ganzen Abend gewartet, aber niemand ist gekommen.', voice: 'f29', emotion: 'sad', scale: 1 },
  { text: 'Sechs Komma acht Millionen Parameter. Glasklare deutsche Stimmen — ganz ohne Cloud, direkt lokal auf deiner CPU.', voice: 'm10', emotion: 'neutral', scale: 1 },
  { text: 'Vierundsiebzig Stimmen in nur sechsundzwanzig Megabyte — fünfzehnfach in Echtzeit auf einer einzigen CPU!', voice: 'f01', emotion: 'neutral', scale: 1 },
  { text: 'Ob Streaming, Podcast, Smartphone oder Laptop: Moderne Software braucht heute keine riesige Cloud mehr.', voice: 'm22', emotion: 'neutral', scale: 1 },
  { text: 'Tief im verwunschenen Wald, wo die Bäume uralte Geheimnisse flüsterten, lebte eine kleine Kartoffel, die alle Stimmen verstand.', voice: 'f29', emotion: 'neutral', scale: 1 },
  {
    text: 'Guten Morgen, hier ist die Zusammenfassung der wichtigsten Nachrichten des Tages aus Wissenschaft, Software und künstlicher Intelligenz.',
    voice: 's01',
    emotion: 'neutral',
    scale: 1,
  },
];

const GLAUBEN = 'Ich kann es kaum glauben, dass wir das heute wirklich geschafft haben';

const V06: Example[] = [
  { text: `${GLAUBEN}.`, voice: 'm10', emotion: 'neutral', scale: 1 },
  { text: `${GLAUBEN}!`, voice: 'm10', emotion: 'happy', scale: 1 },
  { text: `${GLAUBEN}!`, voice: 'm10', emotion: 'angry', scale: 1 },
  { text: `${GLAUBEN}.`, voice: 'm10', emotion: 'sad', scale: 1 },
  { text: 'Das ist ja der absolute Wahnsinn, schau dir dieses Ergebnis auf deiner CPU an!', voice: 'f01', emotion: 'excited', scale: 1 },
  { text: 'Warte mal, hast du dieses seltsame Geräusch draußen im Wald auch gehört?', voice: 'f01', emotion: 'fearful', scale: 1 },
  { text: 'Moment mal — das ganze Modell hat wirklich nur fünfundzwanzig Megabyte und acht Emotionen?', voice: 'm22', emotion: 'surprised', scale: 1 },
  {
    text: 'Guten Morgen, hier ist die Zusammenfassung der wichtigsten Nachrichten des Tages aus Wissenschaft, Software und künstlicher Intelligenz.',
    voice: 's01',
    emotion: 'neutral',
    scale: 1,
  },
];

export const EXAMPLES: Record<ModelId, Example[]> = { nano: NANO, 'v0.6': V06 };

export const EMOTION_NAMES: Record<string, string> = {
  neutral: 'neutral',
  happy: 'fröhlich',
  excited: 'begeistert',
  sad: 'traurig',
  angry: 'wütend',
  fearful: 'ängstlich',
  surprised: 'überrascht',
  disgusted: 'angewidert',
};
