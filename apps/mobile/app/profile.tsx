import { Pressable, Text, View } from 'react-native';
import {
  DEMO_VIEWS,
  LOCALES,
  THEME_MODES,
  TOKENS,
  type DemoViewId,
  type MessageKey,
} from '@mas/design';
import { Body, Screen } from '../src/Screen';
import { usePrefs } from '../src/prefs';

function Choice<T extends string>(props: {
  label: string;
  options: readonly T[];
  value: T;
  onChange: (v: T) => void;
  text: (v: T) => string;
}) {
  const { theme } = usePrefs();
  const c = theme.palette;
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={props.label}
      style={{ gap: TOKENS.spacing[1] }}
    >
      <Text style={{ color: c.text, fontSize: TOKENS.type.h2, fontWeight: '600' }}>
        {props.label}
      </Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: TOKENS.spacing[1] }}>
        {props.options.map((o) => {
          const selected = o === props.value;
          return (
            <Pressable
              key={o}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              onPress={() => props.onChange(o)}
              style={{
                minHeight: TOKENS.touchTargetMin,
                minWidth: TOKENS.touchTargetMin,
                justifyContent: 'center',
                paddingHorizontal: TOKENS.spacing[3],
                borderRadius: TOKENS.radius[3],
                borderWidth: selected ? 2 : 1,
                borderColor: selected ? c.accent : c.muted,
              }}
            >
              <Text style={{ color: c.text, fontWeight: selected ? '700' : '400' }}>
                {props.text(o)}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

export default function Profile() {
  const { t, locale, setLocale, mode, setMode, viewId, setViewId } = usePrefs();
  return (
    <Screen title={t('tab.profile')}>
      <Choice
        label={t('ctx.role')}
        options={DEMO_VIEWS.map((v) => v.id) as DemoViewId[]}
        value={viewId}
        onChange={setViewId}
        text={(v) => t(`view.${v}` as MessageKey)}
      />
      <Choice
        label={t('ctx.language')}
        options={LOCALES}
        value={locale}
        onChange={setLocale}
        text={(l) => t(`locale.${l}` as MessageKey)}
      />
      <Choice
        label={t('ctx.theme')}
        options={THEME_MODES}
        value={mode}
        onChange={setMode}
        text={(m) => t(`theme.${m}` as MessageKey)}
      />
      <Body muted>{t('app.permissionsNote')}</Body>
    </Screen>
  );
}
