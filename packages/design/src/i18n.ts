import type { Money } from '@mas/contracts';

/**
 * D07-20: ES, EN, PT with locale formats. Spanish is the source catalog; the others must have
 * exactly the same keys and placeholders (enforced by tests). Catalogs are data so they can move
 * to an administrable store later without changing callers.
 */
export const LOCALES = ['es', 'en', 'pt'] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = 'es';

/** BCP 47 tags used for Intl formatting. Colombia first (pilot), then neutral regions. */
export const INTL_TAG: Record<Locale, string> = { es: 'es-CO', en: 'en-US', pt: 'pt-BR' };

const es = {
  'app.name': 'MAS',
  'app.demoBanner': 'Demo privada · datos ficticios · concepto no oficial',
  'app.permissionsNote':
    'Vista previa de navegación. Los permisos reales los valida la API en cada solicitud.',
  'ctx.academy': 'Academia',
  'ctx.role': 'Vista demo',
  'ctx.language': 'Idioma',
  'ctx.theme': 'Tema',
  'ctx.notifications': 'Notificaciones',
  'theme.system': 'Automático',
  'theme.light': 'Claro',
  'theme.dark': 'Oscuro',
  'tab.home': 'Inicio',
  'tab.journey': 'Camino',
  'tab.library': 'Biblioteca',
  'tab.community': 'Comunidad',
  'tab.profile': 'Perfil',
  'community.restricted':
    'Modo protegido: sin descubrimiento, feed público ni mensajes de adultos. Supervisado por tu acudiente.',
  'home.greeting': 'Hola, {name}',
  'home.placeholder': 'Esta sección se construye en V1. Aquí verás tu próxima clase y tu progreso.',
  'ws.title': 'Workspace',
  'ws.empty': 'Este rol usa la app móvil; no tiene módulos de workspace.',
  'ws.dashboard': 'Resumen',
  'ws.students': 'Alumnos',
  'ws.affiliations': 'Afiliaciones',
  'ws.classes': 'Clases',
  'ws.evaluations': 'Evaluaciones',
  'ws.checkin': 'Check-in',
  'ws.payments': 'Pagos',
  'ws.finance': 'Finanzas',
  'ws.inventory': 'Inventario',
  'ws.content': 'Contenido',
  'ws.moderation': 'Moderación',
  'ws.reports': 'Reportes',
  'ws.settings': 'Configuración',
  'ws.tenants': 'Organizaciones',
  'view.owner': 'Dueño',
  'view.instructor': 'Instructor',
  'view.reception': 'Recepción',
  'view.finance': 'Finanzas',
  'view.student': 'Alumno',
  'view.minor': 'Alumno menor',
  'view.guardian': 'Acudiente',
  'belt.white': 'Cinturón blanco',
  'belt.blue': 'Cinturón azul',
  'belt.purple': 'Cinturón morado',
  'belt.brown': 'Cinturón marrón',
  'belt.black': 'Cinturón negro',
  'belt.stripes': '{count} grados',
  'locale.es': 'Español',
  'locale.en': 'English',
  'locale.pt': 'Português',
  'auth.title': 'Entrar a la demo',
  'auth.persona': 'Persona ficticia',
  'auth.submit': 'Entrar',
  'auth.logout': 'Salir',
  'auth.note': 'Inicio de sesión simulado: solo personas ficticias, nunca cuentas reales.',
  'invite.title': 'Invitar a la academia',
  'invite.academy': 'Academia',
  'invite.maxUses': 'Usos máximos',
  'invite.hours': 'Vence en (horas)',
  'invite.submit': 'Crear invitación',
  'invite.ready': 'Comparte este código o enlace. Se muestra una sola vez.',
  'invite.link': 'Enlace de invitación',
  'invite.expires': 'Vence: {date}',
  'invite.noStaff': 'Tu cuenta no tiene un rol de staff en ninguna academia.',
  'invite.qrLabel': 'Código QR de la invitación',
  'join.title': 'Unirse a una academia',
  'join.invalid': 'Este enlace de invitación no es válido o está incompleto.',
  'join.signIn': 'Inicia sesión para enviar tu solicitud.',
  'join.submit': 'Solicitar ingreso',
  'join.sent': 'Solicitud enviada a {academy}. El staff de la academia debe aprobarla.',
  'join.existing': 'Ya tienes una afiliación con {academy}. Estado: {status}.',
  'affiliation.approved': 'aprobada',
  'affiliation.rejected': 'rechazada',
  'affiliation.inactive': 'inactiva',
  'affiliation.alumni': 'exalumno',
  'error.generic': 'No se pudo completar: {reason}',
  'start.title': 'Empieza aquí',
  'start.invite': 'Invita alumnos a {tenants}.',
  'start.inviteCta': 'Crear invitación',
  'start.join':
    'Pide a tu academia un enlace o QR de invitación y ábrelo para enviar tu solicitud.',
  'start.pending': 'Tu solicitud a {academies} está pendiente de aprobación.',
  'start.member': 'Eres parte de {academies}.',
  'start.primary': 'Academia principal: {academy}.',
  'start.guardian': 'Acompañas a: {minors}.',
  'start.claim': '¿La academia te dio un código de acudiente? Ingrésalo aquí.',
  'start.claimCode': 'Código de acudiente',
  'start.claimSubmit': 'Verificar código',
  'start.claimed': 'Ahora eres acudiente verificado de {minor}.',
  'profile.title': 'Disciplinas y experiencia',
  'profile.note':
    'Experiencia declarada por ti o por el acudiente. No es un grado ni una credencial y nadie la verifica.',
  'profile.for': 'Perfil de {name}',
  'profile.discipline': 'Disciplina',
  'profile.experience': 'Experiencia',
  'profile.save': 'Guardar',
  'profile.remove': 'Quitar',
  'profile.empty': 'Aún no hay disciplinas.',
  'profile.noIdentity': 'Tu cuenta no tiene una identidad marcial propia.',
  'discipline.bjj': 'Jiu-jitsu brasileño',
  'exp.none': 'Estoy empezando',
  'exp.lt_1y': 'Menos de 1 año',
  'exp.y1_3': 'De 1 a 3 años',
  'exp.y3_5': 'De 3 a 5 años',
  'exp.gt_5y': 'Más de 5 años',
} as const;

export type MessageKey = keyof typeof es;
export type Catalog = Record<MessageKey, string>;

const en: Catalog = {
  'app.name': 'MAS',
  'app.demoBanner': 'Private demo · synthetic data · unofficial concept',
  'app.permissionsNote':
    'Navigation preview. Real permissions are checked by the API on every request.',
  'ctx.academy': 'Academy',
  'ctx.role': 'Demo view',
  'ctx.language': 'Language',
  'ctx.theme': 'Theme',
  'ctx.notifications': 'Notifications',
  'theme.system': 'Automatic',
  'theme.light': 'Light',
  'theme.dark': 'Dark',
  'tab.home': 'Home',
  'tab.journey': 'Journey',
  'tab.library': 'Library',
  'tab.community': 'Community',
  'tab.profile': 'Profile',
  'community.restricted':
    'Protected mode: no discovery, public feed or messages from adults. Supervised by your guardian.',
  'home.greeting': 'Hi, {name}',
  'home.placeholder': 'This section is built in V1. Your next class and progress will show here.',
  'ws.title': 'Workspace',
  'ws.empty': 'This role uses the mobile app; it has no workspace modules.',
  'ws.dashboard': 'Overview',
  'ws.students': 'Students',
  'ws.affiliations': 'Affiliations',
  'ws.classes': 'Classes',
  'ws.evaluations': 'Evaluations',
  'ws.checkin': 'Check-in',
  'ws.payments': 'Payments',
  'ws.finance': 'Finance',
  'ws.inventory': 'Inventory',
  'ws.content': 'Content',
  'ws.moderation': 'Moderation',
  'ws.reports': 'Reports',
  'ws.settings': 'Settings',
  'ws.tenants': 'Organizations',
  'view.owner': 'Owner',
  'view.instructor': 'Instructor',
  'view.reception': 'Front desk',
  'view.finance': 'Finance',
  'view.student': 'Student',
  'view.minor': 'Minor student',
  'view.guardian': 'Guardian',
  'belt.white': 'White belt',
  'belt.blue': 'Blue belt',
  'belt.purple': 'Purple belt',
  'belt.brown': 'Brown belt',
  'belt.black': 'Black belt',
  'belt.stripes': '{count} stripes',
  'locale.es': 'Español',
  'locale.en': 'English',
  'locale.pt': 'Português',
  'auth.title': 'Sign in to the demo',
  'auth.persona': 'Synthetic persona',
  'auth.submit': 'Sign in',
  'auth.logout': 'Sign out',
  'auth.note': 'Simulated sign-in: synthetic personas only, never real accounts.',
  'invite.title': 'Invite to the academy',
  'invite.academy': 'Academy',
  'invite.maxUses': 'Maximum uses',
  'invite.hours': 'Expires in (hours)',
  'invite.submit': 'Create invitation',
  'invite.ready': 'Share this code or link. It is shown only once.',
  'invite.link': 'Invitation link',
  'invite.expires': 'Expires: {date}',
  'invite.noStaff': 'Your account has no staff role in any academy.',
  'invite.qrLabel': 'Invitation QR code',
  'join.title': 'Join an academy',
  'join.invalid': 'This invitation link is not valid or is incomplete.',
  'join.signIn': 'Sign in to send your request.',
  'join.submit': 'Request to join',
  'join.sent': 'Request sent to {academy}. Academy staff must approve it.',
  'join.existing': 'You already have an affiliation with {academy}. Status: {status}.',
  'affiliation.approved': 'approved',
  'affiliation.rejected': 'rejected',
  'affiliation.inactive': 'inactive',
  'affiliation.alumni': 'alumni',
  'error.generic': 'Could not complete: {reason}',
  'start.title': 'Start here',
  'start.invite': 'Invite students to {tenants}.',
  'start.inviteCta': 'Create invitation',
  'start.join': 'Ask your academy for an invitation link or QR and open it to send your request.',
  'start.pending': 'Your request to {academies} is awaiting approval.',
  'start.member': 'You are part of {academies}.',
  'start.primary': 'Primary academy: {academy}.',
  'start.guardian': 'You support: {minors}.',
  'start.claim': 'Did the academy give you a guardian code? Enter it here.',
  'start.claimCode': 'Guardian code',
  'start.claimSubmit': 'Verify code',
  'start.claimed': 'You are now the verified guardian of {minor}.',
  'profile.title': 'Disciplines and experience',
  'profile.note':
    'Experience declared by you or the guardian. It is not a rank or a credential and nobody verifies it.',
  'profile.for': 'Profile of {name}',
  'profile.discipline': 'Discipline',
  'profile.experience': 'Experience',
  'profile.save': 'Save',
  'profile.remove': 'Remove',
  'profile.empty': 'No disciplines yet.',
  'profile.noIdentity': 'Your account has no martial identity of its own.',
  'discipline.bjj': 'Brazilian jiu-jitsu',
  'exp.none': 'Just starting',
  'exp.lt_1y': 'Less than 1 year',
  'exp.y1_3': '1 to 3 years',
  'exp.y3_5': '3 to 5 years',
  'exp.gt_5y': 'More than 5 years',
};

const pt: Catalog = {
  'app.name': 'MAS',
  'app.demoBanner': 'Demo privada · dados fictícios · conceito não oficial',
  'app.permissionsNote':
    'Prévia de navegação. As permissões reais são validadas pela API em cada solicitação.',
  'ctx.academy': 'Academia',
  'ctx.role': 'Visão demo',
  'ctx.language': 'Idioma',
  'ctx.theme': 'Tema',
  'ctx.notifications': 'Notificações',
  'theme.system': 'Automático',
  'theme.light': 'Claro',
  'theme.dark': 'Escuro',
  'tab.home': 'Início',
  'tab.journey': 'Jornada',
  'tab.library': 'Biblioteca',
  'tab.community': 'Comunidade',
  'tab.profile': 'Perfil',
  'community.restricted':
    'Modo protegido: sem descoberta, feed público ou mensagens de adultos. Supervisionado pelo seu responsável.',
  'home.greeting': 'Olá, {name}',
  'home.placeholder':
    'Esta seção é construída na V1. Aqui você verá sua próxima aula e seu progresso.',
  'ws.title': 'Workspace',
  'ws.empty': 'Este papel usa o app móvel; não tem módulos de workspace.',
  'ws.dashboard': 'Resumo',
  'ws.students': 'Alunos',
  'ws.affiliations': 'Afiliações',
  'ws.classes': 'Aulas',
  'ws.evaluations': 'Avaliações',
  'ws.checkin': 'Check-in',
  'ws.payments': 'Pagamentos',
  'ws.finance': 'Finanças',
  'ws.inventory': 'Estoque',
  'ws.content': 'Conteúdo',
  'ws.moderation': 'Moderação',
  'ws.reports': 'Relatórios',
  'ws.settings': 'Configurações',
  'ws.tenants': 'Organizações',
  'view.owner': 'Proprietário',
  'view.instructor': 'Instrutor',
  'view.reception': 'Recepção',
  'view.finance': 'Finanças',
  'view.student': 'Aluno',
  'view.minor': 'Aluno menor',
  'view.guardian': 'Responsável',
  'belt.white': 'Faixa branca',
  'belt.blue': 'Faixa azul',
  'belt.purple': 'Faixa roxa',
  'belt.brown': 'Faixa marrom',
  'belt.black': 'Faixa preta',
  'belt.stripes': '{count} graus',
  'locale.es': 'Español',
  'locale.en': 'English',
  'locale.pt': 'Português',
  'auth.title': 'Entrar na demo',
  'auth.persona': 'Persona fictícia',
  'auth.submit': 'Entrar',
  'auth.logout': 'Sair',
  'auth.note': 'Login simulado: apenas personas fictícias, nunca contas reais.',
  'invite.title': 'Convidar para a academia',
  'invite.academy': 'Academia',
  'invite.maxUses': 'Usos máximos',
  'invite.hours': 'Expira em (horas)',
  'invite.submit': 'Criar convite',
  'invite.ready': 'Compartilhe este código ou link. Ele aparece uma única vez.',
  'invite.link': 'Link do convite',
  'invite.expires': 'Expira: {date}',
  'invite.noStaff': 'Sua conta não tem função de staff em nenhuma academia.',
  'invite.qrLabel': 'Código QR do convite',
  'join.title': 'Entrar em uma academia',
  'join.invalid': 'Este link de convite não é válido ou está incompleto.',
  'join.signIn': 'Entre para enviar sua solicitação.',
  'join.submit': 'Solicitar entrada',
  'join.sent': 'Solicitação enviada para {academy}. A equipe da academia precisa aprová-la.',
  'join.existing': 'Você já tem uma afiliação com {academy}. Status: {status}.',
  'affiliation.approved': 'aprovada',
  'affiliation.rejected': 'recusada',
  'affiliation.inactive': 'inativa',
  'affiliation.alumni': 'ex-aluno',
  'error.generic': 'Não foi possível concluir: {reason}',
  'start.title': 'Comece aqui',
  'start.invite': 'Convide alunos para {tenants}.',
  'start.inviteCta': 'Criar convite',
  'start.join':
    'Peça à sua academia um link ou QR de convite e abra-o para enviar sua solicitação.',
  'start.pending': 'Sua solicitação para {academies} aguarda aprovação.',
  'start.member': 'Você faz parte de {academies}.',
  'start.primary': 'Academia principal: {academy}.',
  'start.guardian': 'Você acompanha: {minors}.',
  'start.claim': 'A academia lhe deu um código de responsável? Digite-o aqui.',
  'start.claimCode': 'Código de responsável',
  'start.claimSubmit': 'Verificar código',
  'start.claimed': 'Agora você é o responsável verificado de {minor}.',
  'profile.title': 'Modalidades e experiência',
  'profile.note':
    'Experiência declarada por você ou pelo responsável. Não é graduação nem credencial e ninguém a verifica.',
  'profile.for': 'Perfil de {name}',
  'profile.discipline': 'Modalidade',
  'profile.experience': 'Experiência',
  'profile.save': 'Salvar',
  'profile.remove': 'Remover',
  'profile.empty': 'Ainda não há modalidades.',
  'profile.noIdentity': 'Sua conta não tem uma identidade marcial própria.',
  'discipline.bjj': 'Jiu-jitsu brasileiro',
  'exp.none': 'Estou começando',
  'exp.lt_1y': 'Menos de 1 ano',
  'exp.y1_3': 'De 1 a 3 anos',
  'exp.y3_5': 'De 3 a 5 anos',
  'exp.gt_5y': 'Mais de 5 anos',
};

export const CATALOGS: Record<Locale, Catalog> = { es, en, pt };

export function isLocale(v: unknown): v is Locale {
  return typeof v === 'string' && (LOCALES as readonly string[]).includes(v);
}

/** Translate with {placeholder} interpolation; falls back to Spanish, then to the key itself. */
export function t(
  locale: Locale,
  key: MessageKey,
  params: Record<string, string | number> = {},
): string {
  const raw = CATALOGS[locale]?.[key] ?? es[key] ?? key;
  return raw.replace(/\{(\w+)\}/g, (m, name: string) =>
    params[name] === undefined ? m : String(params[name]),
  );
}

/** Pick a supported locale from an Accept-Language header or a list of device locales. */
export function negotiateLocale(preferred: string | readonly string[] | null | undefined): Locale {
  const tags =
    typeof preferred === 'string'
      ? preferred
          .split(',')
          .map((part) => {
            const [tag, ...params] = part.trim().split(';');
            const q = params.find((p) => p.trim().startsWith('q='));
            return { tag: tag!.trim(), q: q ? Number(q.trim().slice(2)) : 1 };
          })
          .filter((x) => x.tag && Number.isFinite(x.q) && x.q > 0)
          .sort((a, b) => b.q - a.q)
          .map((x) => x.tag)
      : [...(preferred ?? [])];
  for (const tag of tags) {
    const base = tag.toLowerCase().split('-')[0];
    if (isLocale(base)) return base;
  }
  return DEFAULT_LOCALE;
}

/** ISO 4217 exponents that differ from 2. CLDR display data is not used: it rounds COP to 0. */
const ISO_EXPONENT: Record<string, number> = {
  BIF: 0,
  CLP: 0,
  DJF: 0,
  GNF: 0,
  ISK: 0,
  JPY: 0,
  KMF: 0,
  KRW: 0,
  PYG: 0,
  RWF: 0,
  UGX: 0,
  UYI: 0,
  VND: 0,
  VUV: 0,
  XAF: 0,
  XOF: 0,
  XPF: 0,
  BHD: 3,
  IQD: 3,
  JOD: 3,
  KWD: 3,
  LYD: 3,
  OMR: 3,
  TND: 3,
  CLF: 4,
  UYW: 4,
};
const CURRENCY = /^[A-Z]{3}$/;

/** Decimals of the currency's minor unit (ISO 4217), independent of the display locale. */
export function minorUnitDigits(currency: string): number {
  if (!CURRENCY.test(currency)) throw new RangeError('currency must be an ISO 4217 code');
  return ISO_EXPONENT[currency] ?? 2;
}

/** Money is stored in integer minor units; the currency defines how many decimals it has. */
export function formatMoney(money: Money, locale: Locale): string {
  if (!Number.isSafeInteger(money.amount_minor))
    throw new RangeError('amount_minor must be an integer');
  const digits = minorUnitDigits(money.currency);
  return new Intl.NumberFormat(INTL_TAG[locale], {
    style: 'currency',
    currency: money.currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(money.amount_minor / 10 ** digits);
}

export function formatDate(date: Date, locale: Locale, timeZone = 'America/Bogota'): string {
  return new Intl.DateTimeFormat(INTL_TAG[locale], { dateStyle: 'medium', timeZone }).format(date);
}
