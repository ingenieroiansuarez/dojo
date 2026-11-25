import type { Role } from '@mas/contracts';

const DEMO_ROLES: Role[] = ['owner', 'instructor', 'reception', 'finance'];

export default function Home() {
  return (
    <main>
      <p role="note" style={{ borderLeft: '3px solid #C6A568', paddingLeft: 12, color: '#B3C0CF' }}>
        Demo privada · datos ficticios · concepto no oficial
      </p>
      <h1>MAS · Workspace</h1>
      <p>
        Foundation V0: autenticación demo, contexto de academia y roles verificados en servidor.
      </p>
      <p>Roles de workspace previstos: {DEMO_ROLES.join(', ')}.</p>
    </main>
  );
}
