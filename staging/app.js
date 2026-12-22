(function () {
  'use strict';
  const tg = window.Telegram && window.Telegram.WebApp;
  const cfg = window.TRAINING_DIARY_STAGING_CONFIG;
  const core = window.TrainingDiaryUiCore;
  const cache = new core.ReadCache(), screens = new core.ScreenGuard(), busy = new core.BusyOperations();
  const view = document.getElementById('view'), title = document.getElementById('screenTitle');
  const connection = document.getElementById('connection'), toast = document.getElementById('toast');
  const nav = document.querySelector('.bottom-nav'), overlay = document.getElementById('overlay');
  const state = { screen: '', tab: 'home', workoutId: null, template: null, drafts: new Map(), plans: new Map(), pendingPlans: new Map(), metrics: { count: 0, ms: 0, actions: {}, hits:0, lastScreen:null }, pending: new Map(), reads:new Map(), readEpoch:0, starts:new Map() };
  const TTL = 60000;
  let client, modalVersion = 0, sessionScope;
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const hasId = value => typeof value === 'string' && !!value.trim();
  const templateSummary = t => {
    const count = n => Number.isInteger(n) && n >= 0 ? n : '—';
    return 'Упражнений: ' + count(t.exerciseCount) + ' · Подходов по плану: ' + count(t.plannedSetCount);
  };
  const empty = text => '<div class="empty">' + esc(text) + '</div>';
  function notify(message, error) {
    toast.textContent = message; toast.className = 'toast visible' + (error ? ' error' : '');
    clearTimeout(notify.timer); notify.timer = setTimeout(() => { toast.className = 'toast'; }, 3500);
  }
  function message(error) {
    const code = error && error.code || 'NETWORK_ERROR';
    const messages = { NETWORK_ERROR: 'Нет связи с сервером. Введённые данные сохранены на экране.', INVALID_SERVER_RESPONSE: 'Некорректный ответ сервера.',
      PARTIAL_WRITE: 'Выполнена часть операции. Проверьте тестовую таблицу перед повтором.', IDEMPOTENCY_INDETERMINATE: 'Результат предыдущего запроса неизвестен. Проверьте тренировку.',
      START_RESULT_UNKNOWN: 'Не удалось определить результат запуска. Проверьте историю перед повтором.',
      STAGING_DISABLED: 'Сервер staging не настроен.', USER_NOT_REGISTERED: 'Пользователь не зарегистрирован в staging.',
      DUPLICATE_SET: 'Подход с таким номером уже существует.' };
    return (messages[code] || error?.message || 'Операция не выполнена.') + ' [' + code + ']';
  }
  // The unverified ID is used only to discard memory on a session change.
  // All server requests still authenticate the original initData.
  function scope() {
    try {
      const user = JSON.parse(new URLSearchParams(tg.initData).get('user'));
      return user && user.id != null ? cfg.environment + '|' + cfg.apiUrl + '|' + user.id : null;
    } catch (_) { return null; }
  }
  function checkScope() {
    if (!sessionScope || sessionScope === scope()) return !!sessionScope;
    cache.clear(); state.drafts.clear(); state.plans.clear(); state.pendingPlans.clear(); state.pending.clear(); state.reads.clear(); state.starts.clear(); state.freeIntent=null;
    sessionScope = null; client = null; screens.enter(); state.screen = 'locked'; closeModal();
    view.innerHTML = empty('Сессия изменилась. Откройте приложение заново.');
    connection.textContent = 'Сессия завершена';
    return false;
  }
  function api(action,data={},mutate=false) {
    if(mutate)return apiRequest(action,data,true);
    const key=state.readEpoch+'|'+action+'|'+JSON.stringify(data);
    if(state.reads.has(key))return state.reads.get(key);
    const promise=apiRequest(action,data,false).finally(()=>{if(state.reads.get(key)===promise)state.reads.delete(key);});
    state.reads.set(key,promise);return promise;
  }
  async function apiRequest(action, data = {}, mutate = false) {
    if (!client || !checkScope()) throw { code: 'SERVER_CONFIGURATION' };
    const key = action + '|' + JSON.stringify(data);
    let id;
    if (mutate) {
      id = state.pending.get(key) || client.createRequestId();
      state.pending.set(key, id);
    }
    const start = performance.now(); let serverMs=null;
    try {
      const r = await client.request('staging.app.' + action, { data }, id ? { requestId: id } : undefined);
      if (!checkScope()) throw { code: 'INVALID_CONTEXT' };
      if (mutate) {
        if (['workouts.startFromTemplate','workouts.createWithExercises'].includes(action) && !hasId(r.data?.workout?.Workout_ID) ||
            action==='workouts.create' && !hasId(r.data?.Workout_ID)) throw {code:'INVALID_SERVER_RESPONSE'};
        state.pending.delete(key); state.readEpoch++;
      }
      serverMs=r.serverMs??null;
      return r.data;
    } catch (e) {
      if (['INVALID_INIT_DATA','INVALID_INIT_DATA_SIGNATURE','EXPIRED_INIT_DATA','MISSING_INIT_DATA_FIELDS','INVALID_AUTH_DATE','USER_NOT_REGISTERED','INVALID_CONTEXT'].includes(e.code)) {
        cache.clear(); state.drafts.clear(); state.plans.clear(); state.pendingPlans.clear(); state.pending.clear(); state.reads.clear(); state.starts.clear(); state.freeIntent=null;
        client = null; sessionScope = null; screens.enter(); state.screen = 'locked';
        view.innerHTML = empty('Сессия завершена. Закройте приложение и откройте его снова.');
        connection.textContent = 'Сессия завершена'; closeModal();
      }
      throw e;
    } finally {
      const elapsed = Math.round(performance.now() - start);
      state.metrics.count++; state.metrics.ms += elapsed;
      const item = state.metrics.actions[action] || (state.metrics.actions[action] = { count: 0, ms: 0 });
      item.count++; item.ms += elapsed; item.lastMs=elapsed; item.serverMs=serverMs;
    }
  }
  function enter(screen, label, tab) {
    closeModal(); state.screen = screen;
    if (tab) state.tab = tab;
    title.textContent = label;
    nav.querySelectorAll('button').forEach(b => b.classList.toggle('active', b.dataset.tab === state.tab));
    window.scrollTo(0, 0);
    state.screenStarted=performance.now();state.screenPainted=false;return screens.enter();
  }
  function painted(){if(!state.screenPainted){state.screenPainted=true;state.metrics.lastScreen={name:state.screen,ms:Math.round(performance.now()-state.screenStarted)};}}
  function loading() { view.innerHTML = '<div class="loading">Загрузка…</div>'; }
  async function pages(action, filter = {}, first) {
    let page = first || await api(action, { ...filter, limit: 100, offset: 0 });
    const records = (page.records || []).slice();
    while (records.length < page.total) {
      if (!page.records.length || records.length > 10000) throw { code: 'INVALID_SERVER_RESPONSE' };
      page = await api(action, { ...filter, limit: 100, offset: records.length });
      records.push(...(page.records || []));
    }
    return records;
  }
  const lists = {
    templates: ['templates.list', { activeOnly: false }], exercises: ['exercises.list', { activeOnly: false }],
    muscles: ['muscles.list', {}], workouts: ['workouts.list', {}], active: ['workouts.list', { 'Статус': 'В процессе' }]
  };
  function loadList(key, force = false, first) {
    const [action, filter] = lists[key];
    if (cache.pending.has(key)) return cache.pending.get(key).then(() => cache.peek(key) || []);
    if(cache.peek(key))state.metrics.hits++;
    if (!force && cache.fresh(key, TTL)) return Promise.resolve(cache.peek(key));
    return cache.load(key, () => pages(action, filter, first)).then(() => cache.peek(key) || []);
  }
  function patchList(key, record, idField) {
    const old = cache.peek(key);
    if (!old || !record || !record[idField]) { cache.invalidate(key); return; }
    const found = old.some(x => x[idField] === record[idField]);
    cache.set(key, found ? old.map(x => x[idField] === record[idField] ? { ...x, ...record } : x) : [record, ...old]);
  }
  function updateWorkout(record) {
    patchList('workouts', record, 'Workout_ID');
    const active = cache.peek('active');
    if (active) cache.set('active', [record, ...active.filter(x => x.Workout_ID !== record.Workout_ID)].filter(x => x['Статус'] === 'В процессе'));
    else cache.invalidate('active');
  }
  function openModal(html, kind) {
    modalVersion++; overlay.hidden = false; overlay.innerHTML = '<div class="modal-panel" role="dialog" aria-modal="true" aria-label="' + esc(kind) + '">' + html + '</div>';
    document.body.classList.add('modal-open');
    const input = overlay.querySelector('input'); if (input) input.focus();
    return modalVersion;
  }
  function closeModal() { modalVersion++; overlay.hidden = true; overlay.innerHTML = ''; document.body.classList.remove('modal-open'); }
  function modalHeader(label) { return '<div class="section-title"><h2>' + esc(label) + '</h2><button type="button" class="icon" data-modal="close" aria-label="Закрыть">×</button></div>'; }
  async function guardedButton(button, key, fn) {
    if (button && button.disabled) return;
    if (button) button.disabled = true;
    try { await busy.run(key, fn); } catch (e) { notify(message(e), true); }
    finally { if (button && button.isConnected) button.disabled = false; }
  }
  function homeHtml() {
    const templates = (cache.peek('templates') || []).filter(t => t['Активен']&&!t.startIssue&&hasId(t.Template_ID)&&t.exerciseCount>0).slice(0, 3);
    const activeRows=cache.peek('active')||[],active=activeRows.find(w=>hasId(w.Workout_ID))||activeRows[0];
    return (active ? '<article class="card"><div class="section-title"><h2>Тренировка в процессе</h2><span class="pill">Не завершена</span></div><p class="muted">' + esc(active.Название||'Тренировка без названия') + '</p>' +
      (hasId(active.Workout_ID)?'<div class="inline-actions"><button class="primary" data-do="open-workout" data-id="' + esc(active.Workout_ID) + '">Продолжить</button><button class="danger" data-do="cancel-workout" data-id="' + esc(active.Workout_ID) + '">Отменить</button></div>':'<p class="muted">Запись без идентификатора. Проверьте её в таблице.</p>')+'</article>' : '') +
      '<section class="card"><div class="section-title"><h2>Быстрый старт</h2><button class="link-button" data-do="templates">Все шаблоны</button></div>' +
      (templates.length ? templates.map(t => '<article class="card template-card"><div class="template-info"><strong>' + esc(t.Название) + '</strong><div class="note">' + esc(templateSummary(t)) + '</div></div><button class="primary" data-do="start-template" data-id="' + esc(t.Template_ID) + '">Старт</button></article>').join('') : empty('Нет готовых шаблонов. Создайте шаблон или начните свободную тренировку.')) +
      '</section><div class="actions two"><button class="primary" data-do="free-workout">Свободная тренировка</button><button class="secondary" data-do="new-template">Создать шаблон</button></div>';
  }
  function showHome() {
    const ticket = enter('home', 'Главная', 'home');
    let lastTemplates,lastActive;
    const paint = () => {
      if(!screens.current(ticket))return;
      const templates=cache.peek('templates'),active=cache.peek('active');
      if(templates===lastTemplates&&active===lastActive)return;
      lastTemplates=templates;lastActive=active;view.innerHTML=homeHtml();painted();
    };
    if (cache.peek('templates') && cache.peek('active')) paint(); else loading();
    Promise.all(['templates','active'].map(k => loadList(k))).then(paint).catch(e => {
      if (screens.current(ticket)) { notify(message(e), true); if (!cache.peek('templates')) view.innerHTML = empty('Не удалось загрузить главную.') + '<button data-do="home">Повторить</button>'; }
    });
  }
  function showTemplates() {
    const ticket=enter('templates','Шаблоны','home');
    const paint=rows=>{
      if(!screens.current(ticket))return;
      view.innerHTML='<div class="section-title"><h2>Мои шаблоны</h2><button class="primary" data-do="new-template">Создать</button></div>'+
        (rows.length?rows.map(t=>{
          const issue=t.startIssue || (!hasId(t.Template_ID)?'Нет идентификатора.':!t['Активен']?'Шаблон неактивен.':!t.exerciseCount?'В шаблоне нет упражнений.':'');
          return '<article class="card"><div class="section-title"><strong>'+esc(t.Название)+'</strong><span class="pill">'+(t['Активен']?'Активен':'Неактивен')+'</span></div><p class="note">'+esc(templateSummary(t))+'</p>'+
            (issue?'<p class="muted">'+esc(issue)+'</p>':'')+'<div class="inline-actions"><button class="primary" data-do="start-template" data-id="'+esc(t.Template_ID)+'" '+(issue?'disabled':'')+'>Начать</button>'+
            '<button class="secondary" data-do="edit-template" data-id="'+esc(t.Template_ID)+'" '+(!hasId(t.Template_ID)?'disabled':'')+'>Изменить</button>'+
            '<button class="danger" data-do="deactivate-template" data-id="'+esc(t.Template_ID)+'" '+(!t['Активен']||!hasId(t.Template_ID)?'disabled':'')+'>Деактивировать</button></div></article>';
        }).join(''):empty('Шаблонов пока нет.'))+'<button class="link-button" data-do="home">← На главную</button>';
      painted();
    };
    const cached=cache.peek('templates');if(cached)paint(cached);else loading();
    loadList('templates').then(rows=>{if(rows!==cached)paint(rows);}).catch(e=>{if(screens.current(ticket))notify(message(e),true);});
  }

  function exerciseCards(query) {
    const q = query.trim().toLocaleLowerCase('ru');
    const rows = (cache.peek('exercises') || []).filter(x => String(x.Название).toLocaleLowerCase('ru').includes(q));
    return rows.length ? rows.map(x => '<article class="card"><div class="section-title"><div><strong>' + esc(x.Название) + '</strong><div class="note">' + (!x['Активно'] ? 'Неактивно · ' : '') + (!hasId(x.Exercise_ID) ? 'Запись без идентификатора · ' : '') + esc(x.Комментарий || '') + '</div></div><button class="secondary" data-do="edit-exercise" data-id="' + esc(x.Exercise_ID) + '" ' + (!hasId(x.Exercise_ID) ? 'disabled' : '') + '>Изменить</button></div><button class="link-button" data-do="muscles" data-id="' + esc(x.Exercise_ID) + '" ' + (!hasId(x.Exercise_ID) ? 'disabled' : '') + '>Мышечные группы</button></article>').join('') : empty(q ? 'Ничего не найдено.' : 'Упражнений пока нет.');
  }
  function showExercises() {
    const ticket = enter('exercises', 'Упражнения', 'exercises');
    const cached=cache.peek('exercises');
    view.innerHTML = '<div class="field"><input id="exerciseSearch" placeholder="Поиск упражнений"></div><div class="section-title spaced"><h2>Справочник</h2><button class="primary" data-do="new-exercise">Добавить</button></div><div id="exerciseList">' + (cache.peek('exercises') ? exerciseCards('') : '<div class="loading">Загрузка…</div>') + '</div>';
    if(cached)painted();
    loadList('exercises').then(rows => { if (screens.current(ticket)&&rows!==cached) {document.getElementById('exerciseList').innerHTML = exerciseCards(document.getElementById('exerciseSearch').value);painted();} }).catch(e => { if (screens.current(ticket)) notify(message(e), true); });
  }
  function exerciseEditor(exercise, onSaved) {
    const version = openModal(modalHeader(exercise ? 'Изменить упражнение' : 'Новое упражнение') +
      '<form id="exerciseEdit" class="stack"><label class="field">Название<input name="name" required maxlength="200" value="' + esc(exercise?.Название || '') + '"></label><label class="field">Комментарий<textarea name="comment" maxlength="1000">' + esc(exercise?.Комментарий || '') + '</textarea></label><button class="primary" type="submit">Сохранить</button>' +
      (exercise?.['Активно'] ? '<button type="button" class="danger" data-modal="deactivate">Деактивировать</button>' : '') + '</form>', 'Упражнение');
    const form = overlay.querySelector('form');
    form.onsubmit = e => {
      e.preventDefault(); const name = form.elements.name.value.trim(), comment = form.elements.comment.value;
      if (!name) return;
      guardedButton(form.querySelector('[type=submit]'), 'exercise-edit-' + version, async () => {
        const payload = { Название: name, Комментарий: comment };
        const result = exercise ? await api('exercises.update', { Exercise_ID: exercise.Exercise_ID, ...payload }, true) : await api('exercises.create', payload, true);
        const record = { ...exercise, ...payload, ...result };
        patchList('exercises', record, 'Exercise_ID');
        if (modalVersion === version) { closeModal(); notify('Упражнение сохранено.'); if (onSaved) await onSaved(record); }
      });
    };
    form.querySelector('[data-modal=deactivate]')?.addEventListener('click', e => {
      if (!window.confirm('Деактивировать упражнение? История сохранится.')) return;
      guardedButton(e.currentTarget, 'exercise-deactivate-' + version, async () => {
        const result = await api('exercises.deactivate', { Exercise_ID: exercise.Exercise_ID }, true);
        patchList('exercises', { ...exercise, ...result, Активно: false }, 'Exercise_ID');
        const templates=cache.peek('templates');
        if(templates){
          cache.set('templates',templates.map(t=>({...t,startIssue:'Проверяем доступность упражнений.'})));
          loadList('templates',true).then(()=>{if(state.screen==='home')view.innerHTML=homeHtml();}).catch(()=>{});
        }
        if (modalVersion === version) { closeModal(); notify('Упражнение деактивировано.'); if (onSaved) await onSaved(null); }
      });
    });
  }
  function pickExercise(onPick) {
    const show = () => {
      openModal(modalHeader('Выбрать упражнение') + '<div class="stack"><input id="pickerSearch" placeholder="Поиск упражнения"><div id="pickerList" class="picker-list"></div><button class="secondary" data-modal="create">+ Создать упражнение</button></div>', 'Выбор упражнения');
      const search = overlay.querySelector('#pickerSearch'), list = overlay.querySelector('#pickerList');
      const paint = () => {
        const q = search.value.trim().toLocaleLowerCase('ru');
        const items = (cache.peek('exercises') || []).filter(x => x['Активно'] && hasId(x.Exercise_ID) && String(x.Название).toLocaleLowerCase('ru').includes(q));
        list.innerHTML = items.length ? items.map(x => '<button class="picker-item" data-pick="' + esc(x.Exercise_ID) + '">' + esc(x.Название) + '</button>').join('') : empty('Ничего не найдено. Можно создать упражнение.');
      };
      search.oninput = paint; paint();
      list.onclick = e => { const b = e.target.closest('[data-pick]'); if (!b) return; const x = (cache.peek('exercises') || []).find(r => r.Exercise_ID === b.dataset.pick); if (x) { closeModal(); onPick(x); } };
      overlay.querySelector('[data-modal=create]').onclick = () => exerciseEditor(null, onPick);
    };
    show();
    loadList('exercises').then(() => {
      // The list may have arrived after opening an empty picker.
      if (overlay.querySelector('#pickerSearch')) overlay.querySelector('#pickerSearch').dispatchEvent(new Event('input'));
    }).catch(e => notify(message(e), true));
  }
  function showTemplateEditor(template) {
    const ticket = enter('templateEditor', template ? 'Изменить шаблон' : 'Новый шаблон', 'home');
    const draft = { id: template?.Template_ID || null, name: template?.Название || '', rows: [] };
    state.template = draft;
    const initRows = async () => {
      if (template) {
        const key = 'template:' + template.Template_ID;
        const rows = cache.peek(key) || await cache.load(key, () => pages('templateExercises.list', { Template_ID: template.Template_ID }));
        if (!screens.current(ticket)) return;
        draft.rows = rows.slice().sort((a,b) => a['Порядок'] - b['Порядок']).map(r => ({ exerciseId: r.Exercise_ID, sets: r['Подходы'] }));
      }
      if (!screens.current(ticket)) return;
      view.innerHTML = '<form id="templateForm"><div class="field card"><label for="templateName">Название шаблона</label><input id="templateName" required maxlength="200" value="' + esc(draft.name) + '"></div><section class="card"><div class="section-title"><h2>Упражнения</h2><button type="button" class="link-button" data-do="template-add">+ Добавить</button></div><div id="templateRows" class="stack"></div></section><div class="actions"><button class="primary" type="submit">Сохранить шаблон</button><button class="secondary" type="button" data-do="today-template">Использовать только сегодня</button><button type="button" class="link-button" data-do="templates">Отмена</button></div></form>';
      drawTemplateRows();
    };
    if (template && !cache.peek('template:' + template.Template_ID)) loading();
    initRows().catch(e => { if (screens.current(ticket)) { notify(message(e), true); view.innerHTML = empty('Шаблон не удалось открыть.') + '<button data-do="templates">Назад</button>'; } });
  }
  function drawTemplateRows() {
    const el = document.getElementById('templateRows'); if (!el) return;
    el.innerHTML = state.template.rows.length ? state.template.rows.map((r,i) => {
      const ex = (cache.peek('exercises') || []).find(x => x.Exercise_ID === r.exerciseId);
      return '<div class="exercise-row" data-row="' + i + '"><button type="button" class="secondary choose-exercise" data-do="template-pick" data-index="' + i + '">' + esc(ex?.Название || 'Выбрать упражнение') + '</button><input type="number" min="1" max="30" inputmode="numeric" data-sets="' + i + '" value="' + esc(r.sets) + '" aria-label="План подходов"><div class="inline-actions"><button type="button" class="icon" data-do="row-up" data-index="' + i + '">↑</button><button type="button" class="icon" data-do="row-down" data-index="' + i + '">↓</button><button type="button" class="icon" data-do="row-remove" data-index="' + i + '">×</button></div></div>';
    }).join('') : empty('Добавьте упражнения из справочника.');
  }
  function templatePayload() {
    const d = state.template;
    if (!d.name.trim() || !d.rows.length || d.rows.some(r => !r.exerciseId || !Number.isInteger(Number(r.sets)) || Number(r.sets) < 1 || Number(r.sets) > 30)) {
      notify('Укажите название и количество подходов от 1 до 30 для каждого упражнения.', true); return null;
    }
    return { name: d.name.trim(), rows: d.rows.map((r,i) => ({ Exercise_ID: r.exerciseId, 'Порядок': i + 1, 'Подходы': Number(r.sets) })) };
  }
  async function saveTemplate() {
    const p = templatePayload(); if (!p) return;
    const d = state.template, ticket = screens.version;
    if (!d.id) {
      if (p.rows.length > 10) { notify('За один запрос можно создать до 10 строк шаблона.', true); return; }
      const result = await api('templates.createWithExercises', { Название: p.name, Упражнения: p.rows }, true);
      patchList('templates', { ...result.template, exerciseCount:p.rows.length, plannedSetCount:p.rows.reduce((sum,r) => sum + r['Подходы'],0),startIssue:'' }, 'Template_ID');
    } else {
      const key = 'template:' + d.id;
      const old = cache.peek(key) || await cache.load(key, () => pages('templateExercises.list', { Template_ID: d.id }));
      await api('templates.update', { Template_ID: d.id, Название: p.name }, true);
      try {
        for (const r of old) await api('templateExercises.remove', { TemplateExercise_ID: r.TemplateExercise_ID }, true);
        for (const r of p.rows) await api('templateExercises.create', { Template_ID: d.id, ...r }, true);
      } catch (_) {
        throw { code: 'PARTIAL_WRITE' };
      } finally { cache.invalidate(key); cache.invalidate('templates'); }
    }
    notify('Шаблон сохранён.'); if (screens.current(ticket)) showTemplates();
  }

  function workoutDrafts(id) {
    if (!state.drafts.has(id)) state.drafts.set(id, new Map());
    return state.drafts.get(id);
  }
  function draftRows(id, we) {
    const all = workoutDrafts(id);
    if (!all.has(we)) all.set(we, new Map());
    return all.get(we);
  }
  function ensureRows(id, exercise, saved) {
    const rows = draftRows(id, exercise.WorkoutExercise_ID);
    const maxSaved = Math.max(0, ...saved.map(s => Number(s['Номер подхода']) || 0));
    const planned = (state.plans.get(id) || {})[exercise.WorkoutExercise_ID] || 0;
    for (let n = 1; n <= Math.max(planned, maxSaved || 1); n++) {
      if (!saved.some(s => Number(s['Номер подхода']) === n) && !rows.has(n)) rows.set(n, core.emptyDraft());
    }
    return rows;
  }
  function setRowHtml(we, n, saved, draft, active) {
    const attrs = ' data-we="' + esc(we) + '" data-number="' + n + '"';
    if (saved) {
      const details = [saved['Отдых, сек'] !== '' && saved['Отдых, сек'] != null ? 'Отдых ' + esc(saved['Отдых, сек']) + ' сек' : '',
        saved.RIR !== '' && saved.RIR != null ? 'RIR ' + esc(saved.RIR) : '', saved.Комментарий ? esc(saved.Комментарий) : ''].filter(Boolean).join(' · ');
      return '<div class="set-entry"' + attrs + '><div class="set-row saved-set"><span class="set-label">' + n + '</span><span>' + esc(saved.Повторения) + ' повт.</span><span>' + esc(saved['Вес, кг'] === '' || saved['Вес, кг'] == null ? '—' : saved['Вес, кг']) + ' кг</span><span class="note">' + details + '</span></div></div>';
    }
    if (!active) return '';
    draft = draft || core.emptyDraft();
    return '<form class="setForm stack set-entry"' + attrs + '><div class="set-row"><span class="set-label">' + n + '</span>' +
      '<input name="reps" type="number" min="1" step="1" inputmode="numeric" placeholder="Повт." value="' + esc(draft.reps) + '" required>' +
      '<input name="weight" type="number" min="0" step="0.1" inputmode="decimal" placeholder="Вес кг" value="' + esc(draft.weight) + '">' +
      '<button class="primary" type="submit" aria-label="Сохранить подход">+</button></div><details><summary>Отдых, RIR, комментарий</summary><div class="set-extra">' +
      '<input name="rest" type="number" min="0" step="1" inputmode="numeric" placeholder="Отдых, сек" value="' + esc(draft.rest) + '">' +
      '<input name="rir" type="number" min="0" max="10" step="1" inputmode="numeric" placeholder="RIR" value="' + esc(draft.rir) + '">' +
      '<input name="comment" maxlength="1000" placeholder="Комментарий" value="' + esc(draft.comment) + '"></div></details></form>';
  }
  function exerciseCard(id, x, bundle) {
    const saved = bundle.sets.filter(s => s.WorkoutExercise_ID === x.WorkoutExercise_ID);
    const active = bundle.workout['Статус'] === 'В процессе';
    const drafts = ensureRows(id, x, saved);
    const numbers = [...new Set([...saved.map(s => Number(s['Номер подхода'])), ...drafts.keys()])].sort((a,b) => a-b);
    const rows = numbers.map(n => setRowHtml(x.WorkoutExercise_ID,n,saved.find(s => Number(s['Номер подхода']) === n),drafts.get(n),active)).join('');
    return '<section class="card workout-card" data-card="' + esc(x.WorkoutExercise_ID) + '"><h2>' + esc(x['Название на момент тренировки']) +
      '</h2><div class="set-entries">' + rows + '</div>' + (active ? '<button class="link-button" data-do="extra-set" data-we="' + esc(x.WorkoutExercise_ID) + '">+ Подход</button>' : '') + '</section>';
  }
  function drawWorkout(id, bundle) {
    const active = bundle.workout['Статус'] === 'В процессе';
    view.innerHTML = '<div class="workout-head"><strong>' + esc(bundle.workout.Название) + '</strong><div class="inline-actions spaced">' +
      (active ? '<button class="primary" data-do="finish">Завершить</button><button class="danger" data-do="cancel-workout" data-id="' + esc(id) + '">Отменить</button>' : '<span class="pill">' + esc(bundle.workout['Статус']) + '</span>') +
      '<button class="link-button" data-do="home">Главная</button></div></div><div id="workoutCards">' +
      bundle.exercises.slice().sort((a,b) => a['Порядок'] - b['Порядок']).map(x => exerciseCard(id,x,bundle)).join('') + '</div>' +
      (active ? '<button class="secondary add-exercise-button" data-do="add-workout-exercise">+ Упражнение</button>' : '');painted();
  }
  function showWorkout(id) {
    const ticket = enter('workout', 'Тренировка');
    state.workoutId = id;
    const key = 'workout:' + id, cached = cache.peek(key);
    const accept = bundle => {
      if (state.pendingPlans.has(id)) {
        state.plans.set(id, core.planForSnapshots(bundle.exercises, state.pendingPlans.get(id)));
        state.pendingPlans.delete(id);
      }
    };
    if (cached) { state.metrics.hits++;accept(cached); drawWorkout(id, cached); } else loading();
    if (cache.fresh(key, TTL)) return;
    cache.load(key, () => api('workout.open', { Workout_ID: id })).then(bundle => {
      accept(bundle);
      if (screens.current(ticket) && !cached) drawWorkout(id, bundle);
    }).catch(e => { if (screens.current(ticket)) { notify(message(e), true); if (!cached) view.innerHTML = empty('Тренировку открыть не удалось.') + '<button data-do="open-workout" data-id="' + esc(id) + '">Повторить</button>'; } });
  }
  function currentBundle() { return cache.peek('workout:' + state.workoutId); }
  async function saveSet(form) {
    const id = state.workoutId, we = form.dataset.we, n = Number(form.dataset.number);
    const draft = draftRows(id,we).get(n);
    if (!draft || !Number.isInteger(Number(draft.reps)) || Number(draft.reps) < 1) return;
    const submittedDraft = JSON.stringify(draft);
    const payload = { WorkoutExercise_ID: we, 'Номер подхода': n, 'Повторения': Number(draft.reps) };
    for (const [field, key] of [['weight','Вес, кг'],['rest','Отдых, сек'],['rir','RIR']]) {
      if (draft[field] !== '') payload[key] = Number(draft[field]);
    }
    if (draft.comment) payload['Комментарий'] = draft.comment;
    await guardedButton(form.querySelector('[type=submit]'), 'set:' + id + ':' + we + ':' + n, async () => {
      const inputs = [...form.elements]; inputs.forEach(el => { el.disabled = true; });
      try {
        const result = await api('sets.create', payload, true);
        const key = 'workout:' + id, bundle = cache.peek(key);
        if (!bundle) return;
        const saved = { ...payload, ...result };
        cache.set(key, { ...bundle, sets: [...bundle.sets.filter(s => s.Set_ID !== saved.Set_ID), saved] });
        const rows = draftRows(id,we), changed = JSON.stringify(rows.get(n)) !== submittedDraft;
        const changedDraft = changed ? rows.get(n) : null;
        rows.delete(n);
        let next;
        if (changedDraft && core.hasDraft(changedDraft)) {
          next = Math.max(n, ...rows.keys(), ...bundle.sets.filter(s => s.WorkoutExercise_ID === we).map(s => Number(s['Номер подхода']))) + 1;
          rows.set(next, changedDraft);
        }
        if (state.screen === 'workout' && state.workoutId === id) {
          const visible = [...view.querySelectorAll('.setForm')].find(el => el.dataset.we === we && Number(el.dataset.number) === n);
          const scrollY = window.scrollY;
          if (visible) {
            const el = document.createElement('div'); el.innerHTML = setRowHtml(we,n,saved,null,true);
            const savedEl = el.firstElementChild;
            visible.replaceWith(savedEl);
            if (next) savedEl.insertAdjacentHTML('afterend', setRowHtml(we,next,null,changedDraft,true));
          }
          if (Number.isFinite(scrollY)) window.scrollTo(0, scrollY);
        }
        notify(next ? 'Подход сохранён. Новые значения перенесены в следующий подход.' : 'Подход сохранён.');
      } finally { inputs.forEach(el => { el.disabled = false; }); }
    });
  }
  function addExtraSet(we) {
    const id = state.workoutId, bundle = currentBundle(); if (!bundle) return;
    const rows = draftRows(id,we), saved = bundle.sets.filter(s => s.WorkoutExercise_ID === we);
    const n = Math.max(0, ...rows.keys(), ...saved.map(s => Number(s['Номер подхода']))) + 1;
    rows.set(n, core.emptyDraft());
    const card = [...view.querySelectorAll('[data-card]')].find(el => el.dataset.card === we);
    if (card) card.querySelector('.set-entries').insertAdjacentHTML('beforeend', setRowHtml(we,n,null,rows.get(n),true));
  }
  async function addWorkoutExercise(exercise) {
    const id = state.workoutId, key = 'workout:' + id, bundle = cache.peek(key);
    if (!bundle) return;
    if (busy.pending.has('add-exercise:' + id)) { notify('Дождитесь добавления упражнения.', true); return; }
    const ticket = screens.version;
    await busy.run('add-exercise:' + id, async () => {
      const row = await api('workoutExercises.create', { Workout_ID: id, Exercise_ID: exercise.Exercise_ID,
        'Название на момент тренировки': exercise.Название, 'Порядок': Math.max(0,...bundle.exercises.map(x => Number(x['Порядок']))) + 1 }, true);
      const latest = cache.peek(key) || bundle;
      const updated = { ...latest, exercises: [...latest.exercises.filter(x => x.WorkoutExercise_ID !== row.WorkoutExercise_ID), row] };
      cache.set(key, updated);
      if (screens.current(ticket)) document.getElementById('workoutCards').insertAdjacentHTML('beforeend', exerciseCard(id,row,updated));
      notify('Упражнение добавлено.');
    });
  }
  function acceptStarted(result) {
    if(!hasId(result?.workout?.Workout_ID))throw {code:'START_RESULT_UNKNOWN'};
    const w=result.workout;updateWorkout(w);
    if(result.plannedSets)state.plans.set(w.Workout_ID,result.plannedSets);
    if(Array.isArray(result.snapshots)){
      const catalog=cache.peek('exercises')||[];
      const rows=result.snapshots.map(s=>({...s,Workout_ID:w.Workout_ID,'Название на момент тренировки':catalog.find(e=>e.Exercise_ID===s.Exercise_ID)?.Название,Target_Muscle_ID:''}));
      if(rows.every(r=>typeof r['Название на момент тренировки']==='string'))cache.set('workout:'+w.Workout_ID,{workout:w,exercises:rows,sets:[]});
    }
    return w;
  }
  async function startTemplate(id) {
    if(!hasId(id))throw {code:'INVALID_REFERENCE'};
    const ticket=screens.version,key='template:'+id;
    const date=state.starts.get(key)||new Date().toISOString();state.starts.set(key,date);
    try{
      const result=await api('workouts.startFromTemplate',{Template_ID:id,'Дата и время начала':date},true);
      const w=acceptStarted(result);state.starts.delete(key);
      if(!result.plannedSets){
        try{const rows=cache.peek(key)||await cache.load(key,()=>pages('templateExercises.list',{Template_ID:id}));state.pendingPlans.set(w.Workout_ID,rows);}
        catch(_){notify('Тренировка запущена. План загрузить не удалось.',true);}
      }
      if(screens.current(ticket))showWorkout(w.Workout_ID);
    }catch(e){if(!['NETWORK_ERROR','INVALID_SERVER_RESPONSE','START_RESULT_UNKNOWN','IDEMPOTENCY_INDETERMINATE','PARTIAL_WRITE'].includes(e.code))state.starts.delete(key);throw e;}
  }
  async function startOneOff() {
    const p=templatePayload();if(!p)return;
    const ticket=screens.version,d=state.template,signature=JSON.stringify(p);
    if(d.intent&&d.intent.signature!==signature)throw {code:'START_RESULT_UNKNOWN'};
    if(!d.intent)d.intent={signature,date:new Date().toISOString()};
    try{
      const result=await api('workouts.createWithExercises',{Название:p.name,'Дата и время начала':d.intent.date,Упражнения:p.rows},true);
      const w=acceptStarted(result);delete d.intent;
      if(screens.current(ticket))showWorkout(w.Workout_ID);
    }catch(e){if(!['NETWORK_ERROR','INVALID_SERVER_RESPONSE','START_RESULT_UNKNOWN','IDEMPOTENCY_INDETERMINATE','PARTIAL_WRITE'].includes(e.code))delete d.intent;throw e;}
  }

  function showHistory() {
    const ticket = enter('history', 'История', 'history');
    const paint = rows => { if (!screens.current(ticket)) return;
      view.innerHTML = rows.length ? rows.map(w => '<article class="card"><div class="section-title"><strong>' + esc(w.Название) +
        '</strong><span class="pill">' + esc(w['Статус']) + '</span></div><p class="muted">' + esc(w['Дата и время начала']) + '</p>' +
        '<button class="secondary" data-do="open-workout" data-id="' + esc(w.Workout_ID) + '">Открыть</button></article>').join('') : empty('Тренировок пока нет.');
      painted();
    };
    if (cache.peek('workouts')) paint(cache.peek('workouts')); else loading();
    loadList('workouts').then(paint).catch(e => { if (screens.current(ticket)) notify(message(e), true); });
  }
  function showMuscles(id) {
    const ticket = enter('muscles', 'Мышечные группы', 'exercises');
    const key = 'muscleLinks:' + id;
    const paint = links => {
      if (!screens.current(ticket)) return;
      const muscles = cache.peek('muscles') || [], ex = (cache.peek('exercises') || []).find(x => x.Exercise_ID === id);
      view.innerHTML = '<article class="card"><h2>' + esc(ex?.Название) + '</h2></article>' +
        (muscles.length ? '<form id="muscleForm" class="card stack"><select name="muscle">' + muscles.map(m => '<option value="' + esc(m.Muscle_ID) + '">' + esc(m.Название) + '</option>').join('') +
        '</select><select name="role"><option>Основная</option><option>Вспомогательная</option></select><button class="primary" type="submit">Назначить</button></form>' : empty('Справочник мышечных групп пуст.')) +
        links.map(r => '<article class="card row"><span>' + esc(muscles.find(m => m.Muscle_ID === r.Muscle_ID)?.Название || 'Группа недоступна') + ' · ' + esc(r.Роль) +
          '</span><button class="danger" data-do="remove-muscle" data-id="' + esc(r.Muscle_ID) + '">Убрать</button></article>').join('') +
        '<button class="link-button" data-do="exercises">← К упражнениям</button>';
    };
    state.muscleExercise = id;
    if (cache.peek(key) && cache.peek('muscles')) paint(cache.peek(key)); else loading();
    const alreadyPainted = !!(cache.peek(key) && cache.peek('muscles'));
    Promise.all([loadList('muscles'), cache.fresh(key,TTL) ? Promise.resolve(cache.peek(key)) : cache.load(key, () => pages('exerciseMuscles.list', { Exercise_ID: id }))])
      .then(r => { if (!alreadyPainted) paint(r[1]); }).catch(e => { if (screens.current(ticket)) notify(message(e), true); });
  }
  function showProfile() {
    enter('profile','Профиль','profile');
    view.innerHTML = '<article class="card"><h2>Staging-профиль</h2><p class="muted">Запросов API: ' + state.metrics.count +
      ' · среднее время ' + (state.metrics.count ? Math.round(state.metrics.ms / state.metrics.count) : 0) +
      ' мс</p><p class="muted">Попаданий в кеш: ' + state.metrics.hits + '</p><p class="muted">Последний экран: ' + esc(state.metrics.lastScreen?.name||'—') + ' · ' + (state.metrics.lastScreen?.ms??'—') + ' мс</p></article>' +
      '<section class="card"><h2>Запросы</h2>' + Object.entries(state.metrics.actions).map(([name,m])=>'<p class="note">'+esc(name)+' · '+m.count+' запросов · последний '+m.lastMs+' мс · сервер '+(m.serverMs??'—')+' мс</p>').join('') + '</section><button class="secondary" data-do="check-session">Проверить подключение</button>';
  }
  view.addEventListener('input', e => {
    const el = e.target;
    if (el.id === 'exerciseSearch') document.getElementById('exerciseList').innerHTML = exerciseCards(el.value);
    if (el.id === 'templateName' && state.template) state.template.name = el.value;
    if (el.matches('[data-sets]') && state.template) state.template.rows[Number(el.dataset.sets)].sets = el.value;
    const form = el.closest('.setForm');
    if (form && el.name) { const draft = draftRows(state.workoutId,form.dataset.we).get(Number(form.dataset.number)); if (draft) draft[el.name] = el.value; }
  });
  view.addEventListener('submit', e => {
    e.preventDefault(); const f = e.target;
    if (f.id === 'templateForm') return guardedButton(f.querySelector('[type=submit]'), 'save-template', saveTemplate);
    if (f.matches('.setForm')) return saveSet(f);
    if (f.id === 'freeWorkoutForm') return guardedButton(f.querySelector('[type=submit]'), 'free-workout', async () => {
      const ticket = screens.version, name=f.elements.name.value.trim();
      if(state.freeIntent&&state.freeIntent.name!==name)throw {code:'START_RESULT_UNKNOWN'};
      if(!state.freeIntent)state.freeIntent={name,date:new Date().toISOString()};
      try{
        const w = await api('workouts.create', { 'Дата и время начала': state.freeIntent.date, Название:name, 'Статус': 'В процессе' }, true);
        state.freeIntent=null;updateWorkout(w); if (screens.current(ticket)) showWorkout(w.Workout_ID);
      }catch(e){if(!['NETWORK_ERROR','INVALID_SERVER_RESPONSE','IDEMPOTENCY_INDETERMINATE','PARTIAL_WRITE'].includes(e.code))state.freeIntent=null;throw e;}
    });
    if (f.id === 'muscleForm') return guardedButton(f.querySelector('[type=submit]'), 'save-muscle', async () => {
      const id = state.muscleExercise, ticket = screens.version;
      await api('exerciseMuscles.save', { Exercise_ID: id, Muscle_ID: f.elements.muscle.value, Роль: f.elements.role.value }, true);
      cache.invalidate('muscleLinks:' + id); if (screens.current(ticket)) showMuscles(id);
    });
  });
  nav.addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b) navigate(b.dataset.tab); });
  function navigate(tab) {
    if (tab === 'home') showHome();
    else if (tab === 'history') showHistory();
    else if (tab === 'exercises') showExercises();
    else if (tab === 'profile') showProfile();
  }
  view.addEventListener('click', e => {
    const b = e.target.closest('[data-do]'); if (!b) return;
    const id = b.dataset.id, i = Number(b.dataset.index), action = b.dataset.do;
    const run = (key, fn) => guardedButton(b,key,fn);
    switch (action) {
      case 'home': return showHome();
      case 'templates': return showTemplates();
      case 'exercises': return showExercises();
      case 'new-template': return showTemplateEditor(null);
      case 'edit-template': return showTemplateEditor((cache.peek('templates') || []).find(t => t.Template_ID === id));
      case 'template-add': return pickExercise(x => { state.template.rows.push({ exerciseId: x.Exercise_ID, sets: 3 }); drawTemplateRows(); });
      case 'template-pick': return pickExercise(x => { state.template.rows[i].exerciseId = x.Exercise_ID; drawTemplateRows(); });
      case 'row-remove': state.template.rows.splice(i,1); return drawTemplateRows();
      case 'row-up': case 'row-down': {
        const j = i + (action === 'row-up' ? -1 : 1), rows = state.template.rows;
        if (j >= 0 && j < rows.length) [rows[i],rows[j]] = [rows[j],rows[i]];
        return drawTemplateRows();
      }
      case 'today-template': return run('today-template', startOneOff);
      case 'start-template': return run('start:' + id, () => startTemplate(id));
      case 'free-workout': {
        enter('freeStart','Свободная тренировка');
        view.innerHTML = '<form id="freeWorkoutForm" class="stack"><label class="field card">Название<input name="name" required maxlength="200" value="Свободная тренировка"></label><button class="primary" type="submit">Начать</button><button type="button" class="link-button" data-do="home">Отмена</button></form>'; return;
      }
      case 'open-workout': return showWorkout(id);
      case 'cancel-workout': return run('cancel:'+id,async()=>{
        if(!window.confirm('Отменить тренировку? Записанные подходы останутся в истории.'))return;
        const ticket=screens.version,result=await api('workouts.cancel',{Workout_ID:id},true);
        updateWorkout(result);const key='workout:'+id,bundle=cache.peek(key);
        if(bundle)cache.set(key,{...bundle,workout:{...bundle.workout,...result}});
        if(screens.current(ticket)){if(state.screen==='workout'&&cache.peek(key))drawWorkout(id,cache.peek(key));else showHome();}
        notify('Тренировка отменена.');
      });
      case 'new-exercise': return exerciseEditor(null, () => { if (state.screen === 'exercises') document.getElementById('exerciseList').innerHTML = exerciseCards(document.getElementById('exerciseSearch').value); });
      case 'edit-exercise': return exerciseEditor((cache.peek('exercises') || []).find(x => x.Exercise_ID === id), () => { if (state.screen === 'exercises') document.getElementById('exerciseList').innerHTML = exerciseCards(document.getElementById('exerciseSearch').value); });
      case 'muscles': return showMuscles(id);
      case 'remove-muscle': return run('remove-muscle:' + id, async () => {
        if (!window.confirm('Убрать связь?')) return;
        const ex = state.muscleExercise, ticket = screens.version;
        await api('exerciseMuscles.remove', { Exercise_ID: ex, Muscle_ID: id }, true);
        cache.invalidate('muscleLinks:' + ex); if (screens.current(ticket)) showMuscles(ex);
      });
      case 'deactivate-template': return run('deactivate-template:' + id, async () => {
        if (!window.confirm('Деактивировать шаблон?')) return;
        const ticket = screens.version, result = await api('templates.deactivate', { Template_ID: id }, true);
        patchList('templates', result, 'Template_ID'); if (screens.current(ticket)) showTemplates();
      });
      case 'add-workout-exercise': return pickExercise(x => { addWorkoutExercise(x).catch(err => notify(message(err), true)); });
      case 'extra-set': return addExtraSet(b.dataset.we);
      case 'finish': return run('finish:' + state.workoutId, async () => {
        const workoutId = state.workoutId, ticket = screens.version, all = workoutDrafts(workoutId);
        if ([...busy.pending.keys()].some(k => k.startsWith('set:' + workoutId + ':') || k === 'add-exercise:' + workoutId)) {
          notify('Дождитесь сохранения текущих изменений.', true); return;
        }
        if ([...all.values()].some(rows => [...rows.values()].some(core.hasDraft)) &&
            !window.confirm('Есть несохранённые подходы. Завершить без них?')) return;
        const result = await api('workouts.finish', { Workout_ID: workoutId }, true);
        updateWorkout(result); const key = 'workout:' + workoutId, bundle = cache.peek(key);
        if (bundle) cache.set(key, { ...bundle, workout: { ...bundle.workout, ...result } });
        state.drafts.delete(workoutId);
        if (screens.current(ticket) && cache.peek(key)) drawWorkout(workoutId, cache.peek(key));
        notify('Тренировка завершена.');
      });
      case 'check-session': return run('session', async () => { const s = await api('session.check'); notify(s.tableAvailable && s.authenticated ? 'Подключение подтверждено.' : 'Проверка не пройдена.', !s.tableAvailable); });
    }
  });
  overlay.addEventListener('click', e => {
    if (e.target === overlay || e.target.closest('[data-modal=close]')) {
      if (overlay.querySelector('button:disabled')) return;
      closeModal();
    }
  });
  for (const root of [nav, view, overlay]) {
    for (const type of ['click','input','submit']) root.addEventListener(type, e => {
      if (!checkScope()) { e.preventDefault(); e.stopImmediatePropagation(); }
    }, true);
  }
  document.addEventListener('visibilitychange', () => { if (sessionScope) checkScope(); });
  async function init() {
    if (tg && typeof tg.expand === 'function') tg.expand();
    if (!tg || !tg.initData) { connection.textContent = 'Откройте из Telegram'; view.innerHTML = empty('Запустите приложение через staging-бота.'); return; }
    if (!cfg || cfg.environment !== 'staging' || !/^https:\/\/script\.google\.com\/macros\/s\/[^/]+\/exec$/.test(cfg.apiUrl) || cfg.apiUrl.includes('PASTE_')) {
      connection.textContent = 'Staging не настроен'; view.innerHTML = empty('Проверьте staging/config.js.'); return;
    }
    sessionScope = scope();
    if (!sessionScope) { connection.textContent = 'Нет данных пользователя'; view.innerHTML = empty('Откройте приложение из Telegram.'); return; }
    client = window.TrainingDiaryStagingApi.createClient({ url: cfg.apiUrl, telegramWebApp: tg });
    try {
      const b = await api('bootstrap');
      if (!b.authenticated || !b.tableAvailable || b.environment !== 'staging') throw { code: 'INVALID_SERVER_RESPONSE' };
      for (const key of Object.keys(lists)) {
        const page = b[key]; if (!page || !Array.isArray(page.records)) throw { code: 'INVALID_SERVER_RESPONSE' };
        cache.set(key, page.records);
        if (page.total > page.records.length) {
          const [action, filter] = lists[key];
          cache.load(key, () => pages(action, filter, page)).catch(() => notify('Не удалось загрузить весь список.', true));
        }
      }
      connection.textContent = 'Staging · подключено'; if (tg.ready) tg.ready(); showHome();
    } catch (e) { connection.textContent = 'Ошибка подключения'; view.innerHTML = empty(message(e)); }
  }
  init();
})();

