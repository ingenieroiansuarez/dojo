import { Tabs } from 'expo-router/js-tabs';
import { tabsFor, TOKENS, type TabKey } from '@mas/design';
import { PrefsProvider, usePrefs } from '../src/prefs';

/** Route file for each of the five tabs (D07-06). */
const ROUTE: Record<TabKey, string> = {
  home: 'index',
  journey: 'journey',
  library: 'library',
  community: 'community',
  profile: 'profile',
};

function AppTabs() {
  const { theme, t, view } = usePrefs();
  const c = theme.palette;
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: c.accent,
        tabBarInactiveTintColor: c.muted,
        tabBarStyle: { backgroundColor: c.surface, minHeight: TOKENS.touchTargetMin + 12 },
      }}
    >
      {tabsFor({ isMinor: view.isMinor }).map((tab) => (
        <Tabs.Screen
          key={tab.key}
          name={ROUTE[tab.key]}
          options={{ title: t(tab.label), tabBarAccessibilityLabel: t(tab.label) }}
        />
      ))}
    </Tabs>
  );
}

export default function Layout() {
  return (
    <PrefsProvider>
      <AppTabs />
    </PrefsProvider>
  );
}
