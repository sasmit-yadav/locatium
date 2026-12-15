import { translate, useLangStore } from '../i18n';

const STATUS_CODES = { 400: 'invalidInput', 401: 'signIn', 403: 'forbidden',
  404: 'missing', 409: 'conflict', 413: 'tooLarge', 429: 'limit' };

export function apiError(body = {}, status = 503, fallback = '') {
  const error = new Error();
  error.status = status;
  error.code = body.code || STATUS_CODES[status] || 'unavailable';
  Object.defineProperty(error, 'message', {
    get() {
      const lang = useLangStore.getState().lang;
      if (lang === 'en' && status < 500) return body.error || body.message || fallback || translate(lang, 'error.' + error.code);
      const key = 'error.' + error.code;
      const message = translate(lang, key);
      return message === key ? translate(lang, 'error.' + (STATUS_CODES[status] || 'unavailable')) : message;
    },
  });
  return error;
}
