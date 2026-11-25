import { Body, Screen } from '../src/Screen';
import { usePrefs } from '../src/prefs';

export default function Home() {
  const { t, view } = usePrefs();
  return (
    <Screen title={t('home.greeting', { name: t(`view.${view.id}`) })}>
      <Body>{t('home.placeholder')}</Body>
      <Body muted>{t('app.permissionsNote')}</Body>
    </Screen>
  );
}
