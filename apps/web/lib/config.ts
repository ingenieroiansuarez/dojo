/** Server-side settings. The browser never talks to the API directly, so none are NEXT_PUBLIC. */
export const apiUrl = (): string => process.env.MAS_API_URL ?? 'http://127.0.0.1:3001';
export const webOrigin = (): string => process.env.MAS_WEB_ORIGIN ?? 'http://127.0.0.1:3000';
