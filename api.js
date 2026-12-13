/* Reusable, Telegram-authenticated JSON client for the TrainingDiary Apps Script API. */
(function (global) {
  'use strict';

  function ApiError(code, message, requestId) {
    this.name = 'TrainingDiaryApiError';
    this.code = code || 'API_ERROR';
    this.message = message || 'Запрос не выполнен.';
    this.requestId = requestId || null;
  }
  ApiError.prototype = Object.create(Error.prototype);
  ApiError.prototype.constructor = ApiError;

  function createRequestId() {
    return global.crypto && typeof global.crypto.randomUUID === 'function'
      ? global.crypto.randomUUID()
      : 'req-' + Date.now() + '-' + Math.random().toString(16).slice(2);
  }

  function createClient(config) {
    if (!config || typeof config.url !== 'string' || !/^https:\/\//.test(config.url)) {
      throw new ApiError('SERVER_CONFIGURATION', 'URL сервера не настроен.');
    }
    var telegram = config.telegramWebApp || (global.Telegram && global.Telegram.WebApp);

    async function request(action, payload, options) {
      options = options || {};
      if (!telegram || typeof telegram.initData !== 'string' || !telegram.initData) {
        throw new ApiError('MISSING_INIT_DATA', 'Откройте приложение из Telegram.');
      }
      if (typeof action !== 'string' || !action) throw new ApiError('INVALID_REQUEST', 'Не задано действие API.');
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new ApiError('INVALID_REQUEST', 'payload должен быть объектом.');
      }
      var id = options.requestId === undefined ? createRequestId() : options.requestId;
      if (typeof id !== 'string' || !/^[A-Za-z0-9._:-]{1,100}$/.test(id)) {
        throw new ApiError('INVALID_REQUEST_ID', 'Некорректный requestId.');
      }
      var response;
      try {
        response = await global.fetch(config.url, {
          method: 'POST',
          mode: 'cors',
          redirect: 'follow',
          headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
          body: JSON.stringify({ initData: telegram.initData, action: action, requestId: id, payload: payload })
        });
      } catch (_) {
        throw new ApiError('NETWORK_ERROR', 'Не удалось связаться с сервером.', id);
      }
      var parsed;
      try { parsed = JSON.parse(await response.text()); }
      catch (_) { throw new ApiError('INVALID_SERVER_RESPONSE', 'Получен ответ неожиданного формата.', id); }
      if (!parsed || typeof parsed.ok !== 'boolean' || !parsed.error && !parsed.ok) {
        throw new ApiError('INVALID_SERVER_RESPONSE', 'Получен ответ неожиданного формата.', id);
      }
      if (!parsed.ok) {
        throw new ApiError(parsed.error && parsed.error.code, parsed.error && parsed.error.message, parsed.requestId || id);
      }
      return { data: parsed.data, requestId: parsed.requestId || id };
    }

    return { request: request, createRequestId: createRequestId };
  }

  global.TrainingDiaryApi = { createClient: createClient, ApiError: ApiError };
})(window);
