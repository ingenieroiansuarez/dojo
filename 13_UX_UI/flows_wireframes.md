# UX flows y wireframes de referencia
Five tabs: Inicio / Camino / Biblioteca / Comunidad / Perfil. Header selector academia/rol, notificaciones, acceso contextual Sensei. Roles admin usan workspace lateral web; instructor tablet con botones grandes. Minor role sin descubrimiento, feed público ni DM adulto. Theme tokens configurable con contraste AA objetivo, focus, lector, texto escalable, reduced motion; nunca color solo para rango/estado.
```text
MOBILE HOME          JOURNEY             KNOWLEDGE
[MAS] [context][!]   [belt + stripes]    [search + filters]
[Greeting]          [timeline]          [featured technique]
[rank / stats]      [training metrics]  [atlas][articles]
[next class]        [skill graph]       [favorites][3D]
[QR][AI][plan]      [diary][goals]      [Sensei][downloads]
[5 tabs]            [5 tabs]            [5 tabs]
COMMUNITY            PROFILE              OWNER WEB
[feed filters]       [avatar + rank]      [sidebar] [context]
[post / sources]     [passport QR]        [KPI][KPI][KPI]
[react/report]       [credentials]        [trend][cash]
[groups][events]     [affiliations]       [table / filters]
[5 tabs]             [settings]           [export / actions]
```
Flujos: onboarding → verify → select academy → requested → approved; instructor roster → check-in → evaluate → approve → credential pending → testnet verified; library search → technique → graph → game → save offline → sync; adult feed → post → report → moderation; guardian link → verify → consent → child dashboard; CRM lead → trial → membership → payment sandbox → ledger → receipt; POS SKU → reserve → pay → fulfill → return; superadmin demo persona → isolated tenant → reset confirm. Errors use problem detail safe; loading skeleton; empty actionable; retry; no offline mutation for rank/payment.
Component contracts: Button (variant/loading/disabled/a11y label); Belt (rank/stripes/scheme/text); CredentialCard (status/issuer/testnet flag); DataTable (columns/filter/cursor/export scope); TechniqueCard (review status/source/locale); ConsentGate (scope/guardian/expiry); Money (minor/currency); DemoBanner (environment/providerMode); QRScanner (camera permission/expiry/error); GraphViewer (nodes, edges, text alternative); MediaViewer (license/review). Prototype HTML served by simulator demonstrates subset; inventory CSV is planning, not 280 designed screens.
