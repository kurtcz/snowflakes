// The few words a shared card shows its visitor, in the visitor's language (the
// browser's first of Czech, Slovak or English; English otherwise). Whoever opens
// a card reads them, so the browser decides, not the link.

type Lang = 'en' | 'cs' | 'sk';

const WORDS = {
  open: { en: 'Tap to open', cs: 'Otevřít', sk: 'Otvoriť' },
  openLabel: { en: 'Open the card (with sound)', cs: 'Otevřít (se zvukem)', sk: 'Otvoriť (so zvukom)' },
  makeYourOwn: { en: 'Tap to make your own', cs: 'Vytvořte si vlastní', sk: 'Vytvorte si vlastnú' },
} satisfies Record<string, Record<Lang, string>>;

const lang: Lang = (() => {
  for (const tag of navigator.languages ?? [navigator.language]) {
    const l = tag.toLowerCase().split('-')[0];
    if (l === 'cs' || l === 'sk' || l === 'en') return l;
  }
  return 'en';
})();

export const word = (key: keyof typeof WORDS) => WORDS[key][lang];
export const wordLang = lang;
