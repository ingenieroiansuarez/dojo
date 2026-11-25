import { Body, Screen } from '../src/Screen';
import { usePrefs } from '../src/prefs';

export default function Community() {
  const { t, view } = usePrefs();
  return (
    <Screen title={t('tab.community')}>
      {view.isMinor ? (
        <Body>{t('community.restricted')}</Body>
      ) : (
        <Body muted>{t('home.placeholder')}</Body>
      )}
    </Screen>
  );
}
