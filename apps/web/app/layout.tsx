import type { ReactNode } from 'react';
import { TOKENS, cssVariables } from '@mas/design';

const vars = (scheme: 'light' | 'dark') =>
  Object.entries(cssVariables(TOKENS.color[scheme]))
    .map(([k, v]) => `${k}:${v}`)
    .join(';');

// Automatic theme follows the OS; data-theme on a wrapper forces light or dark (D07-05).
const css = `
:root{${vars('dark')};color-scheme:dark}
@media (prefers-color-scheme: light){:root{${vars('light')};color-scheme:light}}
[data-theme=dark]{${vars('dark')};color-scheme:dark}
[data-theme=light]{${vars('light')};color-scheme:light}
*{box-sizing:border-box}
body{margin:0;font-family:system-ui,sans-serif;font-size:${TOKENS.type.body}px;line-height:1.5}
.mas-root{min-height:100vh;background:var(--mas-bg);color:var(--mas-text)}
a{color:var(--mas-accent)}
a:focus-visible,button:focus-visible{outline:3px solid var(--mas-accent);outline-offset:2px}
.mas-chip{display:inline-flex;align-items:center;min-height:${TOKENS.touchTargetMin}px;padding:0 ${TOKENS.spacing[3]}px;border-radius:${TOKENS.radius[3]}px;border:1px solid var(--mas-muted);color:var(--mas-text);text-decoration:none}
.mas-chip[aria-current=true]{border-color:var(--mas-accent);font-weight:600}

.mas-page{max-width:640px;margin:0 auto;padding:${TOKENS.spacing[4]}px}
.mas-form{display:grid;gap:${TOKENS.spacing[3]}px;margin:${TOKENS.spacing[4]}px 0}
.mas-form label,.mas-invite label{display:grid;gap:${TOKENS.spacing[1]}px}
input,select,button{font:inherit;min-height:${TOKENS.touchTargetMin}px}
.mas-invite input{width:100%}
.mas-inline{display:inline-flex;gap:${TOKENS.spacing[2]}px;align-items:center;flex-wrap:wrap}
.mas-form label.mas-check{display:flex;gap:${TOKENS.spacing[2]}px;align-items:center;min-height:${TOKENS.touchTargetMin}px}
.mas-table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
.mas-table th,.mas-table td{padding:${TOKENS.spacing[1]}px ${TOKENS.spacing[2]}px;border-bottom:1px solid var(--mas-muted)}
.mas-table th[scope=row]{text-align:left;font-weight:400}
.mas-table thead th:first-child{text-align:left}
.mas-table td,.mas-table thead th+th{text-align:right}
.mas-media{list-style:none;padding:0;display:grid;gap:${TOKENS.spacing[2]}px}
.mas-media img,.mas-media video{display:block;max-width:100%;max-height:360px;border-radius:${TOKENS.radius[2]}px}
.mas-media audio{width:100%}
.mas-trust{display:inline-block;padding:0 ${TOKENS.spacing[2]}px;border-radius:${TOKENS.radius[3]}px;border:1px solid var(--mas-muted);font-size:0.875em}
.mas-trust-verified,.mas-trust-certified,.mas-trust-sourced{border-color:var(--mas-accent);font-weight:600}
.mas-verify{border:2px solid var(--mas-muted);border-radius:${TOKENS.radius[2]}px;padding:${TOKENS.spacing[3]}px;margin:${TOKENS.spacing[3]}px 0}
.mas-verify-verified{border-color:var(--mas-accent)}
.mas-verify-invalid{border-style:dashed;border-color:var(--mas-text)}
.mas-code{width:100%;font-family:monospace}
.mas-qr{width:min(320px,100%);background:#fff;padding:${TOKENS.spacing[3]}px;border-radius:${TOKENS.radius[2]}px}
.mas-qr svg{display:block;width:100%;height:auto}
@media (prefers-reduced-motion: reduce){*{animation:none!important;transition:none!important}}
`;

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="es">
      <head>
        <style dangerouslySetInnerHTML={{ __html: css }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
