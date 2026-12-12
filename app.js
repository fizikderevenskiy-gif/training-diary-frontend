/* Set this to the deployed Apps Script Web App /exec URL before hosting. */
const API_URL = 'https://script.google.com/macros/s/AKfycbwzM7oBqxpjo8cWkIi3MEedKdQxruGi5-0SCZCe7TUk_lX-c5ysYm_RNpdJmug4sNRK/exec';

(function () {
  const button = document.getElementById('checkButton');
  const env = document.getElementById('environment');
  const result = document.getElementById('result');
  const title = document.getElementById('resultTitle');
  const message = document.getElementById('resultMessage');
  const code = document.getElementById('resultCode');
  const tg = window.Telegram && window.Telegram.WebApp;
  const inTelegram = !!(tg && typeof tg.initData === 'string' && tg.initData.length > 0);

  function setState(state, heading, detail, errorCode) {
    result.className = 'result result-' + state;
    title.textContent = heading;
    message.textContent = detail;
    code.hidden = !errorCode;
    code.textContent = errorCode ? 'Код: ' + errorCode : '';
  }
  function requestId() {
    return window.crypto && typeof window.crypto.randomUUID === 'function'
      ? window.crypto.randomUUID()
      : 'req-' + Date.now() + '-' + Math.random().toString(16).slice(2);
  }
  function safeErrorText(errorCode) {
    const messages = {
      INVALID_INIT_DATA: 'Telegram не подтвердил данные запуска. Закройте Mini App и откройте его снова из бота.',
      MISSING_INIT_DATA_FIELDS: 'Telegram передал неполные данные запуска. Закройте Mini App и откройте его снова из бота.',
      INVALID_INIT_DATA_SIGNATURE: 'Подпись данных Telegram не прошла проверку. Перезапустите Mini App из бота; если ошибка повторяется, сообщите владельцу проекта.',
      INVALID_AUTH_DATE: 'Telegram передал дату запуска в неверном формате. Перезапустите Mini App из бота.',
      EXPIRED_INIT_DATA: 'Данные запуска устарели. Перезапустите Mini App из бота.',
      USER_NOT_REGISTERED: 'Ваш Telegram-аккаунт пока не подключён к TrainingDiary.',
      SERVER_CONFIGURATION: 'Серверная проверка не настроена. Сообщите владельцу проекта.',
      USER_SPREADSHEET_UNAVAILABLE: 'Сервер не может открыть вашу таблицу. Сообщите владельцу проекта.',
      SHEET_NOT_FOUND: 'В вашей таблице не найдена нужная структура. Сообщите владельцу проекта.',
      SCHEMA_MISMATCH: 'Структура вашей таблицы не совпадает с настройкой приложения.',
      ACTION_NOT_ALLOWED: 'Проверка подключения сейчас недоступна.',
      INTERNAL_ERROR: 'Серверная ошибка. Попробуйте позже.'
    };
    return messages[errorCode] || 'Сервер отклонил проверку. Попробуйте позже или сообщите владельцу проекта.';
  }

  if (!inTelegram) {
    env.textContent = 'Открыто вне Telegram';
    setState('error', 'Нужен запуск из Telegram', 'Откройте Mini App через чат с ботом TrainingDiary.');
    button.disabled = true;
    return;
  }
  if (typeof API_URL !== 'string' || !/^https:\/\//.test(API_URL) || API_URL.indexOf('PASTE_') >= 0) {
    env.textContent = 'Telegram Web App';
    setState('error', 'Сервер ещё не настроен', 'Укажите URL развёрнутого Apps Script Web App в app.js.');
    button.disabled = true;
    return;
  }
  env.textContent = 'Telegram Web App подключён';
  button.disabled = false;

  button.addEventListener('click', async function () {
    if (!tg.initData) {
      setState('error', 'Нет initData', 'Закройте Mini App и откройте его повторно из личного чата с ботом.');
      return;
    }
    button.disabled = true;
    setState('loading', 'Проверяем подключение…', 'Ожидаем ответ сервера.');
    try {
      const response = await fetch(API_URL, {
        method: 'POST',
        mode: 'cors',
        redirect: 'follow',
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        body: JSON.stringify({ initData: tg.initData, action: 'session.check', requestId: requestId(), payload: {} })
      });
      const text = await response.text();
      let data;
      try { data = JSON.parse(text); }
      catch (_) { throw new Error('INVALID_SERVER_RESPONSE'); }
      if (!data || typeof data.ok !== 'boolean' || !data.error && !data.ok) throw new Error('INVALID_SERVER_RESPONSE');
      if (!data.ok) {
        const errorCode = data.error && typeof data.error.code === 'string' ? data.error.code : 'SERVER_REJECTED';
        setState('error', 'Проверка не пройдена', safeErrorText(errorCode), errorCode);
        return;
      }
      if (!data.data || data.data.authenticated !== true || data.data.tableAvailable !== true) throw new Error('INVALID_SERVER_RESPONSE');
      setState('success', 'Авторизация успешна, таблица доступна', 'Сервер проверил Telegram и нашёл вашу рабочую таблицу.');
    } catch (error) {
      const isFormatError = error && error.message === 'INVALID_SERVER_RESPONSE';
      const errorCode = isFormatError ? 'INVALID_SERVER_RESPONSE' : 'NETWORK_ERROR';
      setState('error', isFormatError ? 'Некорректный ответ сервера' : 'Не удалось связаться с сервером', isFormatError ? 'Получен ответ неожиданного формата.' : 'Проверьте соединение. Если проблема повторяется, проверьте доступность Web App и ограничения браузера Telegram.', errorCode);
    } finally {
      button.disabled = false;
    }
  });
  if (tg && typeof tg.ready === 'function') tg.ready();
})();
