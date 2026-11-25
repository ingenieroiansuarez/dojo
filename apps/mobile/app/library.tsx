import { Body, Screen } from '../src/Screen';
import { usePrefs } from '../src/prefs';

export default function Tab() {
  const { t } = usePrefs();
  return (
    <Screen title={t('tab.library')}>
      <Body muted>{t('home.placeholder')}</Body>
    </Screen>
  );
}
