import { createContext, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { languagePreferenceKey, translate, type Language, type MessageKey } from './messages';

export type { MessageKey } from './messages';

function initialLanguage(): Language {
  try {
    return localStorage.getItem(languagePreferenceKey) === 'en' ? 'en' : 'ar';
  } catch {
    return 'ar';
  }
}

type Locale = {
  language: Language;
  locale: string;
  t: (key: MessageKey, values?: Record<string, string | number>) => string;
  number: (value: number) => string;
  switchLanguage: () => void;
};

const LocaleContext = createContext<Locale | null>(null);

export function LocaleProvider({ children }: { children: ReactNode }) {
  const [language, setLanguage] = useState(initialLanguage);
  useLayoutEffect(() => {
    document.documentElement.lang = language;
    document.documentElement.dir = language === 'ar' ? 'rtl' : 'ltr';
    document.title = translate(language, 'Dental Clinic · Staff Dashboard');
  }, [language]);

  const context = useMemo<Locale>(() => {
    const locale = language === 'ar' ? 'ar-EG' : 'en';
    const formatter = new Intl.NumberFormat(locale);
    return {
      language,
      locale,
      t: (key, values) => translate(language, key, values),
      number: value => formatter.format(value),
      switchLanguage: () => {
        const next = language === 'ar' ? 'en' : 'ar';
        setLanguage(next);
        try {
          localStorage.setItem(languagePreferenceKey, next);
        } catch {
          // The current UI still switches when local storage is blocked.
        }
      },
    };
  }, [language]);
  return <LocaleContext.Provider value={context}>{children}</LocaleContext.Provider>;
}

export function useLocale() {
  const context = useContext(LocaleContext);
  if (!context) throw new Error('LocaleProvider is required');
  return context;
}

export function LanguageSwitch() {
  const { language, switchLanguage, t } = useLocale();
  return <button type="button" className="text-button language-switch"
    aria-label={t(language === 'ar' ? 'Switch to English' : 'Switch to Arabic')} onClick={switchLanguage}>
    {language === 'ar' ? <span lang="en" dir="ltr">English</span> : <span lang="ar" dir="rtl">العربية</span>}
  </button>;
}
