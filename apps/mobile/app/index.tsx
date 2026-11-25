import type { Role } from '@mas/contracts';
import { Text, View } from 'react-native';

const tabs = ['Inicio', 'Camino', 'Biblioteca', 'Comunidad', 'Perfil'] as const;
const defaultRole: Role = 'student';

export default function Home() {
  return (
    <View style={{ flex: 1, backgroundColor: '#111820', padding: 32, justifyContent: 'center' }}>
      <Text
        accessibilityRole="header"
        style={{ color: '#C6A568', fontSize: 36, fontWeight: 'bold' }}
      >
        MAS.
      </Text>
      <Text style={{ color: '#F2F4F7', fontSize: 18 }}>Concepto no oficial · Foundation</Text>
      <Text style={{ color: '#B3C0CF' }}>Sin datos reales. Rol demo inicial: {defaultRole}.</Text>
      <Text style={{ color: '#B3C0CF', marginTop: 16 }}>{tabs.join(' · ')}</Text>
    </View>
  );
}
