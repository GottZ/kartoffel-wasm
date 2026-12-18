// The eight samples of the model card (README of the model repository): text, voice, emotion.

export interface Example {
  text: string;
  voice: string;
  emotion: string;
  scale: number;
}

const GLAUBEN = 'Ich kann es kaum glauben, dass wir das heute wirklich geschafft haben';

export const EXAMPLES: Example[] = [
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
