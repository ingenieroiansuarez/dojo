import type { ReactNode } from 'react';
export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="es">
      <body
        style={{ background: '#111820', color: '#F2F4F7', fontFamily: 'system-ui', padding: 32 }}
      >
        {children}
      </body>
    </html>
  );
}
