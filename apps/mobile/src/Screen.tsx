import type { ReactNode } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { TOKENS } from '@mas/design';
import { usePrefs } from './prefs';

/** Common screen frame: demo banner, title and themed surface. */
export function Screen({ title, children }: { title: string; children?: ReactNode }) {
  const { theme, t } = usePrefs();
  const c = theme.palette;
  const s = TOKENS.spacing;
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: c.bg }}
      contentContainerStyle={{ padding: s[4] }}
    >
      <Text
        accessibilityRole="text"
        style={{ color: c.muted, borderLeftWidth: 3, borderLeftColor: c.accent, paddingLeft: s[2] }}
      >
        {t('app.demoBanner')}
      </Text>
      <Text
        accessibilityRole="header"
        style={{ color: c.text, fontSize: TOKENS.type.h1, fontWeight: '700', marginTop: s[4] }}
      >
        {title}
      </Text>
      <View style={{ marginTop: s[3], gap: s[2] }}>{children}</View>
    </ScrollView>
  );
}

export function Body({ children, muted }: { children: ReactNode; muted?: boolean }) {
  const { theme } = usePrefs();
  return (
    <Text
      style={{
        color: muted ? theme.palette.muted : theme.palette.text,
        fontSize: TOKENS.type.body,
      }}
    >
      {children}
    </Text>
  );
}
