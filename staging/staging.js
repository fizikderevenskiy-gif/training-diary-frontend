(function () {
  'use strict';
  const tg = window.Telegram && window.Telegram.WebApp;
  const config = window.TRAINING_DIARY_STAGING_CONFIG;
  const runButton = document.getElementById('runButton');
  const cleanupButton = document.getElementById('cleanupButton');
  const environment = document.getElementById('environment');
  const result = document.getElementById('result');
  const title = document.getElementById('resultTitle');
  const message = document.getElementById('resultMessage');
  const resultCode = document.getElementById('resultCode');
  const stepList = document.getElementById('steps');
  const RUN_KEY = 'trainingDiaryStagingRunId';
  let busy = false;
  let runId = sessionStorage.getItem(RUN_KEY) || createRunId();
  sessionStorage.setItem(RUN_KEY, runId);
  const stagedIds = { exerciseId: null, templateId: null, workoutId: null };

  function createRunId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
    return 'staging-' + Date.now() + '-' + Math.random().toString(16).slice(2);
  }
  function setState(kind, heading, detail, code) {
    result.className = 'result result-' + kind;
    title.textContent = heading;
    message.textContent = detail;
    resultCode.hidden = !code;
    resultCode.textContent = code ? 'Код: ' + code : '';
  }
  function addStep(name, ok, detail) {
    const item = document.createElement('li');
    item.className = ok ? 'step-pass' : 'step-fail';
    item.textContent = (ok ? 'PASS · ' : 'FAIL · ') + name + (detail ? ' — ' + detail : '');
    stepList.appendChild(item);
  }
  function fail(code) {
    const safe = {
      MISSING_INIT_DATA: 'Откройте эту страницу через отдельного staging-бота в Telegram.',
      STAGING_DISABLED: 'Сервер отклонил тестовые операции: это не staging backend.',
      STAGING_CONFIGURATION: 'Staging backend не прошёл защитную проверку окружения.',
      TEST_SHEETS_NOT_CONFIGURED: 'На staging backend не заданы две тестовые таблицы.',
      PRODUCTION_DENYLIST_REQUIRED: 'На staging backend не задан список рабочих таблиц для блокировки.',
      USER_NOT_REGISTERED: 'Этот Telegram-пользователь не зарегистрирован в staging-проекте.',
      INVALID_INIT_DATA_SIGNATURE: 'Telegram не подтвердил подпись запуска.',
      EXPIRED_INIT_DATA: 'Данные запуска устарели. Перезапустите Mini App из Telegram.',
      INVALID_REFERENCE: 'Не найдена связанная staging-запись.',
      STAGING_RECORD_NOT_OWNED: 'Действие отклонено: запись не принадлежит этой диагностике.',
      STAGING_LEDGER_ERROR: 'Не удалось проверить владельца диагностических записей.',
      STAGING_LEDGER_CAPACITY: 'Достигнут лимит staging-журналов. Очистите завершённый запуск.',
      STAGING_TRACKING_FAILED: 'Запись могла сохраниться, но сервер не смог зарегистрировать её для очистки. Остановите проверку и проверьте staging-копию.',
      IDEMPOTENCY_CONFLICT: 'Повторный запрос использовал другой набор данных.',
      IDEMPOTENCY_INDETERMINATE: 'Предыдущий запрос прервался; безопасный повтор заблокирован.',
      PARTIAL_WRITE: 'Составная операция записалась частично. Не повторяйте её с новым requestId; проверьте staging-данные.',
      NETWORK_ERROR: 'Не удалось связаться с staging backend. Проверьте deployment URL и доступность сервера.',
      INVALID_SERVER_RESPONSE: 'Staging backend вернул ответ неожиданного формата.'
    };
    return safe[code] || 'Операция не выполнена. Проверьте код ошибки и журнал staging Apps Script.';
  }
  function requireTelegramAndConfig() {
    if (!tg || typeof tg.initData !== 'string' || !tg.initData) throw { code: 'MISSING_INIT_DATA' };
    if (!config || config.environment !== 'staging' || typeof config.apiUrl !== 'string' ||
        !/^https:\/\/script\.google\.com\/macros\/s\/[^/]+\/exec$/.test(config.apiUrl) ||
        config.apiUrl.indexOf('PASTE_') >= 0) throw { code: 'STAGING_CONFIGURATION' };
  }
  let client;
  try {
    requireTelegramAndConfig();
    client = window.TrainingDiaryApi.createClient({ url: config.apiUrl, telegramWebApp: tg });
  } catch (error) {
    environment.textContent = 'Staging не настроен или открыт вне Telegram';
    setState('error', 'Проверка недоступна', fail(error && error.code || 'STAGING_CONFIGURATION'), error && error.code || 'STAGING_CONFIGURATION');
    return;
  }

  function request(action, data, requestId) {
    const payload = { runId: runId };
    if (action !== 'diagnostics.cleanup') payload.data = data || {};
    return client.request('staging.' + action, payload, requestId ? { requestId: requestId } : undefined);
  }
  async function runStep(name, action) {
    try { const result = await action(); addStep(name, true); return result; }
    catch (error) { const code = error && error.code || 'UNKNOWN_ERROR'; addStep(name, false, code); throw error; }
  }
  async function runDiagnostic() {
    if (busy) return;
    busy = true;
    runButton.disabled = true;
    cleanupButton.disabled = true;
    stepList.replaceChildren();
    setState('loading', 'Выполняется диагностика…', 'Операции направляются только в staging-действия backend.');
    try {
      const session = await runStep('Авторизация и доступность staging-таблицы', async function () {
        return (await request('session.check')).data;
      });
      if (!session.authenticated || !session.tableAvailable || session.environment !== 'staging') throw { code: 'INVALID_SERVER_RESPONSE' };

      await runStep('Чтение упражнений', async function () {
        const response = await request('exercises.list', { limit: 20, offset: 0 });
        if (!Array.isArray(response.data.records)) throw { code: 'INVALID_SERVER_RESPONSE' };
      });

      const marker = 'TD-STAGING-' + runId;
      const exercise = await runStep('Создание тестового упражнения', async function () {
        const response = await request('exercises.create', { Название: marker + '-exercise', Комментарий: '', Активно: true }, client.createRequestId());
        if (!response.data || !response.data.Exercise_ID) throw { code: 'INVALID_SERVER_RESPONSE' };
        stagedIds.exerciseId = response.data.Exercise_ID;
        return response.data;
      });

      await runStep('Редактирование созданного упражнения', async function () {
        const response = await request('exercises.update', { Exercise_ID: exercise.Exercise_ID, Название: marker + '-exercise-edited' }, client.createRequestId());
        if (!response.data || response.data.Exercise_ID !== exercise.Exercise_ID) throw { code: 'INVALID_SERVER_RESPONSE' };
      });

      const template = await runStep('Создание шаблона', async function () {
        const response = await request('templates.createWithExercises', {
          Название: marker + '-template',
          Упражнения: [{ Exercise_ID: exercise.Exercise_ID, Порядок: 1, Подходы: 2 }]
        }, client.createRequestId());
        if (!response.data || !response.data.template || !response.data.template.Template_ID) throw { code: 'INVALID_SERVER_RESPONSE' };
        stagedIds.templateId = response.data.template.Template_ID;
        return response.data.template;
      });

      const workout = await runStep('Запуск тренировки по шаблону', async function () {
        const response = await request('workouts.startFromTemplate', { Template_ID: template.Template_ID, Название: marker + '-workout', 'Дата и время начала': new Date().toISOString() }, client.createRequestId());
        if (!response.data || !response.data.workout || !response.data.workout.Workout_ID) throw { code: 'INVALID_SERVER_RESPONSE' };
        stagedIds.workoutId = response.data.workout.Workout_ID;
        return response.data.workout;
      });

      await runStep('Сохранение подхода и повтор с тем же requestId', async function () {
        const items = await request('workoutExercises.list', { Workout_ID: workout.Workout_ID, limit: 10, offset: 0 });
        const parent = items.data.records && items.data.records[0];
        if (!parent || !parent.WorkoutExercise_ID) throw { code: 'INVALID_SERVER_RESPONSE' };
        const payload = { WorkoutExercise_ID: parent.WorkoutExercise_ID, 'Номер подхода': 1, Повторения: 8, 'Вес, кг': 20 };
        const requestId = client.createRequestId();
        const first = await request('sets.create', payload, requestId);
        const repeat = await request('sets.create', payload, requestId);
        if (!first.data || !repeat.data || first.data.Set_ID !== repeat.data.Set_ID) throw { code: 'IDEMPOTENCY_CONFLICT' };
      });

      await runStep('Завершение тренировки', async function () {
        await request('workouts.finish', { Workout_ID: workout.Workout_ID }, client.createRequestId());
      });

      await runStep('Проверка записи в истории', async function () {
        const history = await request('workouts.history', { Workout_ID: workout.Workout_ID });
        if (!history.data || !history.data.found || history.data.record.Workout_ID !== workout.Workout_ID) throw { code: 'INVALID_SERVER_RESPONSE' };
      });

      await runStep('Проверка изоляции тестовых таблиц', async function () {
        const check = await request('isolation.check', { Exercise_ID: exercise.Exercise_ID });
        if (!check.data || check.data.isolated !== true) throw { code: 'STAGING_ISOLATION_FAILED' };
      });

      await runStep('Деактивация упражнения без удаления истории', async function () {
        await request('exercises.deactivate', { Exercise_ID: exercise.Exercise_ID }, client.createRequestId());
        const history = await request('workouts.history', { Workout_ID: workout.Workout_ID });
        if (!history.data || !history.data.found) throw { code: 'INVALID_SERVER_RESPONSE' };
        const snapshots = await request('workoutExercises.list', { Workout_ID: workout.Workout_ID, limit: 10, offset: 0 });
        if (!snapshots.data || !Array.isArray(snapshots.data.records) || snapshots.data.records.length !== 1) throw { code: 'INVALID_SERVER_RESPONSE' };
      });
      cleanupButton.disabled = false;
      setState('success', 'Staging-проверка завершена', 'Все HTTP-сценарии пройдены. Созданные записи останутся в тестовой копии до нажатия кнопки очистки.');
    } catch (error) {
      const code = error && error.code || 'UNKNOWN_ERROR';
      cleanupButton.disabled = false;
      setState('error', 'Проверка остановлена', fail(code), code);
    } finally {
      busy = false;
      runButton.disabled = false;
    }
  }
  async function cleanup() {
    if (busy) return;
    busy = true;
    runButton.disabled = true;
    cleanupButton.disabled = true;
    setState('loading', 'Очищаем диагностические записи…', 'Сервер удалит только записи, сохранённые в журнале этой диагностики.');
    try {
      const response = await request('diagnostics.cleanup', {}, client.createRequestId());
      if (!response.data || response.data.cleaned !== true) throw { code: 'INVALID_SERVER_RESPONSE' };
      stagedIds.exerciseId = stagedIds.templateId = stagedIds.workoutId = null;
      runId = createRunId();
      sessionStorage.setItem(RUN_KEY, runId);
      stepList.replaceChildren();
      setState('success', 'Очистка завершена', 'Удалены только записи, созданные этой staging-диагностикой.');
    } catch (error) {
      const code = error && error.code || 'UNKNOWN_ERROR';
      setState('error', 'Очистка не подтверждена', fail(code), code);
      cleanupButton.disabled = false;
    } finally {
      busy = false;
      runButton.disabled = false;
    }
  }
  environment.textContent = 'Отдельный staging-бот · staging backend';
  runButton.disabled = false;
  cleanupButton.disabled = false;
  runButton.addEventListener('click', runDiagnostic);
  cleanupButton.addEventListener('click', cleanup);
  if (typeof tg.ready === 'function') tg.ready();
})();
