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
  const v6=window.TrainingDiaryV6;
  let client, queue, localStore, planKey, localState, ownSheetUrl, booting=false, modalVersion = 0, sessionScope;
  const finishing=new Set();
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
      DRAFT_SCOPE_CHANGED: 'Привязка таблицы изменилась. Черновик сохранён локально. Откройте приложение заново.',
      STAGING_DISABLED: 'Сервер staging не настроен.', USER_NOT_REGISTERED: 'Пользователь не зарегистрирован в staging.',
      DUPLICATE_SET: 'Подход с таким номером уже существует.',TEMPLATE_CONFLICT:'Шаблон изменён на сервере. Сохраните локальный черновик и сравните его с актуальной версией.',
      START_RESULT_UNKNOWN:'Результат предыдущей попытки неизвестен. Повторите исходное действие с прежними данными или сначала проверьте историю.',
      LOCAL_STORAGE_ERROR:'Локальное хранилище недоступно.',SAVE_PENDING:'Сначала завершите повторную отправку.' };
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
    if(queue)queue.close();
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
  async function apiRequest(action, data = {}, mutate = false, explicitId) {
    if (!client || !checkScope()) throw { code: 'SERVER_CONFIGURATION' };
    const key = action + '|' + JSON.stringify(data);
    let id=explicitId;
    if (mutate) {
      id = explicitId || state.pending.get(key) || client.createRequestId();
      state.pending.set(key, id);
    }
    const start = performance.now(); let serverMs=null;
    try {
      const r = await client.request('staging.app.' + action, { data }, id ? { requestId: id } : undefined);
      state.connection='connected';
      if (!checkScope()) throw { code: 'INVALID_CONTEXT' };
      if (mutate) {
        if (['workouts.startFromTemplate','workouts.createWithExercises'].includes(action) && !hasId(r.data?.workout?.Workout_ID) ||
            action==='workouts.create' && !hasId(r.data?.Workout_ID)) throw {code:'INVALID_SERVER_RESPONSE'};
        state.pending.delete(key); state.readEpoch++;
      }
      if(explicitId)state.readEpoch++;
      serverMs=r.serverMs??null;
      return r.data;
    } catch (e) {
      if(e.code==='NETWORK_ERROR')state.connection='offline';
      if (['INVALID_INIT_DATA','INVALID_INIT_DATA_SIGNATURE','EXPIRED_INIT_DATA','MISSING_INIT_DATA_FIELDS','INVALID_AUTH_DATE','USER_NOT_REGISTERED','INVALID_CONTEXT'].includes(e.code)) {
        if(queue)queue.close();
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
    if(screen!=='workout')state.editWorkout=null;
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
    invalidateHistory();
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
    const catalog=cache.peek('templates')||[],templates=(localState?.value.favorites||[]).map(id=>catalog.find(t=>t.Template_ID===id))
      .filter(t=>t&&t['Активен']&&!t.startIssue&&hasId(t.Template_ID)&&t.exerciseCount>0);
    const drafts=Object.entries(localState?.value.templates||{}).map(([key,d])=>'<article class="card"><strong>'+esc(d.name||'Новый шаблон')+
      '</strong><p class="note">'+(d.id?'Редактирование шаблона':'Черновик шаблона')+'</p><div class="inline-actions"><button class="secondary" data-do="resume-template" data-id="'+esc(key)+'">Продолжить</button><button class="link-button danger-text" data-do="discard-template" data-id="'+esc(key)+'">Удалить черновик</button></div></article>').join('');
    const activeRows=cache.peek('active')||[],active=activeRows.find(w=>hasId(w.Workout_ID))||activeRows[0];
    return (active ? '<article class="card"><div class="section-title"><h2>Тренировка в процессе</h2><span class="pill">Не завершена</span></div><p class="muted">' + esc(active.Название||'Тренировка без названия') + '</p>' +
      (hasId(active.Workout_ID)?'<div class="inline-actions"><button class="primary" data-do="open-workout" data-id="' + esc(active.Workout_ID) + '">Продолжить</button><button class="danger" data-do="cancel-workout" data-id="' + esc(active.Workout_ID) + '">Отменить</button></div>':'<p class="muted">Запись без идентификатора. Проверьте её в таблице.</p>')+'</article>' : '') +
      '<section class="card"><div class="section-title"><h2>Быстрый старт</h2><button class="link-button" data-do="templates">Все шаблоны</button></div>' +
      (templates.length ? templates.map(t => '<article class="card template-card"><div class="template-info"><strong>' + esc(t.Название) + '</strong><div class="note">' + esc(templateSummary(t)) + '</div></div><button class="primary" data-do="start-template" data-id="' + esc(t.Template_ID) + '">Старт</button></article>').join('') : empty('Выберите избранные шаблоны для быстрого старта в полном списке.')) +
      '</section>'+drafts+'<div class="actions two"><button class="primary" data-do="free-workout">Свободная тренировка</button><button class="secondary" data-do="new-template">Создать шаблон</button></div>';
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
      const favorites=localState.value.favorites;
      rows=rows.slice().sort((a,b)=>(favorites.includes(a.Template_ID)?favorites.indexOf(a.Template_ID):99)-(favorites.includes(b.Template_ID)?favorites.indexOf(b.Template_ID):99));
      view.innerHTML='<div class="section-title"><h2>Мои шаблоны</h2><button class="primary" data-do="new-template">Создать</button></div>'+
        (rows.length?rows.map(t=>{
          const issue=t.startIssue || (!hasId(t.Template_ID)?'Нет идентификатора.':!t['Активен']?'Шаблон неактивен.':!t.exerciseCount?'В шаблоне нет упражнений.':'');
          return '<article class="card"><div class="section-title"><strong>'+esc(t.Название)+'</strong><span class="pill">'+(t['Активен']?'Активен':'Неактивен')+'</span></div><p class="note">'+esc(templateSummary(t))+'</p>'+
            (issue?'<p class="muted">'+esc(issue)+'</p>':'')+'<div class="inline-actions"><button class="primary" data-do="start-template" data-id="'+esc(t.Template_ID)+'" '+(issue?'disabled':'')+'>Начать</button>'+
            '<button class="secondary" data-do="edit-template" data-id="'+esc(t.Template_ID)+'" '+(!hasId(t.Template_ID)?'disabled':'')+'>Изменить</button>'+
            '<button class="secondary" data-do="favorite-template" data-id="'+esc(t.Template_ID)+'" '+(issue&&!localState.value.favorites.includes(t.Template_ID)?'disabled':'')+'>'+((localState?.value.favorites||[]).includes(t.Template_ID)?'Убрать из избранного':'В избранное')+'</button>'+
            ((localState.value.favorites||[]).includes(t.Template_ID)?'<button class="icon" data-do="favorite-up" data-id="'+esc(t.Template_ID)+'" aria-label="Выше">↑</button><button class="icon" data-do="favorite-down" data-id="'+esc(t.Template_ID)+'" aria-label="Ниже">↓</button>':'')+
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
    const key=exercise?'edit:'+exercise.Exercise_ID:'new';
    const stored=localState?.value.exercises[key]||{};
    const version = openModal(modalHeader(exercise ? 'Изменить упражнение' : 'Новое упражнение') +
      '<form id="exerciseEdit" class="stack"><label class="field">Название<input name="name" required maxlength="200" value="' + esc(stored.name??exercise?.Название??'') + '"></label><label class="field">Комментарий<textarea name="comment" maxlength="1000">' + esc(stored.comment??exercise?.Комментарий??'') + '</textarea></label><button class="primary" type="submit">Сохранить</button>' +
      (exercise?.['Активно'] ? '<button type="button" class="danger" data-modal="deactivate">Деактивировать</button>' : '') + '</form>', 'Упражнение');
    const form = overlay.querySelector('form');
    function keep(){
      const d=localState.value.exercises[key]||{};
      d.name=form.elements.name.value;d.comment=form.elements.comment.value;
      localState.value.exercises[key]=d;saveLocal();return d;
    }
    form.oninput=keep;
    form.onsubmit = e => {
      e.preventDefault(); const name = form.elements.name.value.trim(), comment = form.elements.comment.value;
      if (!name) return;
      guardedButton(form.querySelector('[type=submit]'), 'exercise-edit-' + version, async () => {
        const payload = { Название: name, Комментарий: comment };
        const d=keep(),requestId=localIntent(d,JSON.stringify(payload));
        let result;
        try{result=exercise ? await apiRequest('exercises.update', { Exercise_ID: exercise.Exercise_ID, ...payload }, true,requestId) : await apiRequest('exercises.create', payload, true,requestId);}
        catch(e){if(definiteFailure(e)){delete d.intent;saveLocal();}throw e;}
        delete localState.value.exercises[key];saveLocal();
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
  function saveLocal(){
    try{localState.save();}catch(e){notify('Не удалось сохранить локальный черновик. Проверьте другую вкладку и хранилище.',true);throw {code:'LOCAL_STORAGE_ERROR'};}
  }
  function localIntent(d,signature){
    if(d.intent&&d.intent.signature!==signature)throw {code:'START_RESULT_UNKNOWN'};
    if(!d.intent){d.intent={signature,id:client.createRequestId()};saveLocal();}
    return d.intent.id;
  }
  function definiteFailure(e){
    return ['REQUIRED_FIELD','INVALID_TYPE','INVALID_NUMBER','INVALID_INPUT','INVALID_REFERENCE','INACTIVE_REFERENCE','INVALID_STATE','INVALID_STATUS','TEMPLATE_CONFLICT','UNKNOWN_FIELD'].includes(e?.code);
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
  function persistTemplate(){
    const d=state.template;if(!d)return;
    localState.value.templates[v6.draftKey(d.id)]=JSON.parse(JSON.stringify(d));saveLocal();
  }
  function clearTemplate(d){
    delete localState.value.templates[v6.draftKey(d.id)];saveLocal();
  }
  function showTemplateEditor(template) {
    if(state.templateBusy){notify('Дождитесь сохранения шаблона.',true);return;}
    const ticket = enter('templateEditor', template ? 'Изменить шаблон' : 'Новый шаблон', 'home');
    const key=v6.draftKey(template?.Template_ID),saved=localState.value.templates[key];
    const draft = saved?JSON.parse(JSON.stringify(saved)):{ id: template?.Template_ID || null, name: template?.Название || '', rows: [],baseline:null };
    state.template = draft;
    const initRows = async () => {
      if (template&&!saved) {
        const key = 'template:' + template.Template_ID;
        const rows = cache.peek(key) || await cache.load(key, () => pages('templateExercises.list', { Template_ID: template.Template_ID }));
        if (!screens.current(ticket)) return;
        draft.rows = rows.slice().sort((a,b) => a['Порядок'] - b['Порядок']).map(r => ({ exerciseId: r.Exercise_ID, sets: r['Подходы'] }));
        draft.baseline=v6.templateBaseline(template.Название,rows);
      }
      if (!screens.current(ticket)) return;
      view.innerHTML = '<form id="templateForm"><div class="field card"><label for="templateName">Название шаблона</label><input id="templateName" required maxlength="200" value="' + esc(draft.name) + '"></div><section class="card"><div class="section-title"><h2>Упражнения</h2><button type="button" class="link-button" data-do="template-add">+ Добавить</button></div><div id="templateRows" class="stack"></div></section><div class="actions"><button class="primary" type="submit">Сохранить шаблон</button><button class="secondary" type="button" data-do="today-template">Использовать только сегодня</button><button type="button" class="link-button" data-do="templates">Отмена</button></div></form>';
      drawTemplateRows();
      if(saved)notify('Черновик восстановлен.');
    };
    if (template && !cache.peek('template:' + template.Template_ID)) loading();
    initRows().catch(e => { if (screens.current(ticket)) { notify(message(e), true); view.innerHTML = empty('Шаблон не удалось открыть.') + '<button data-do="templates">Назад</button>'; } });
  }
  function drawTemplateRows() {
    const el = document.getElementById('templateRows'); if (!el) return;
    el.innerHTML = state.template.rows.length ? state.template.rows.map((r,i) => {
      const ex = (cache.peek('exercises') || []).find(x => x.Exercise_ID === r.exerciseId);
      return '<div class="template-row" data-row="'+i+'"><div class="row-move"><button type="button" class="icon" data-do="row-up" data-index="'+i+'" '+(i===0?'disabled':'')+' aria-label="Вверх">↑</button><button type="button" class="icon" data-do="row-down" data-index="'+i+'" '+(i===state.template.rows.length-1?'disabled':'')+' aria-label="Вниз">↓</button></div><div class="row-name"><button type="button" class="secondary choose-exercise" data-do="template-pick" data-index="'+i+'">'+esc(ex?.Название||'Выбрать упражнение')+'</button><button type="button" class="link-button danger-text" data-do="row-remove" data-index="'+i+'">Удалить</button></div><div class="row-sets"><span class="note">Подходы</span><div class="set-quick"><button type="button" class="step" data-do="row-step" data-index="'+i+'" data-delta="-1">−1</button><input type="number" min="1" max="30" inputmode="numeric" data-sets="'+i+'" value="'+esc(r.sets)+'" aria-label="Подходы"><button type="button" class="step" data-do="row-step" data-index="'+i+'" data-delta="1">+1</button></div></div></div>';
    }).join('')+'<button type="button" class="secondary" data-do="template-add">+ Добавить упражнение</button>' : empty('Добавьте упражнения из справочника.')+'<button type="button" class="secondary" data-do="template-add">+ Добавить упражнение</button>';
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
    if(!d.id&&p.rows.length>10){notify('Новый шаблон может содержать до 10 строк.',true);return;}
    const replacement=d.id?{Template_ID:d.id,Название:p.name,Упражнения:p.rows,expected:d.baseline}:null;
    if(replacement&&encodeURIComponent(JSON.stringify({data:replacement})).replace(/%[0-9A-F]{2}|./g,'x').length>3500){
      notify('Шаблон превышает размер одного запроса. Черновик сохранён локально.',true);return;
    }
    persistTemplate();
    const requestId=localIntent(d,'save:'+JSON.stringify(p));persistTemplate();
    try{
    if (!d.id) {
      const result = await apiRequest('templates.createWithExercises', { Название: p.name, Упражнения: p.rows }, true,requestId);
      patchList('templates', { ...result.template, exerciseCount:p.rows.length, plannedSetCount:p.rows.reduce((sum,r) => sum + r['Подходы'],0),startIssue:'' }, 'Template_ID');
    } else {
      try{await apiRequest('templates.replace',replacement,true,requestId);}
      finally{cache.invalidate('template:'+d.id);cache.invalidate('templates');}
    }
    clearTemplate(d);notify('Шаблон сохранён.'); if (screens.current(ticket)) showTemplates();
    }catch(e){if(definiteFailure(e)){delete d.intent;persistTemplate();}throw e;}
  }
  async function templateAction(fn){
    if(state.templateBusy)return;
    state.templateBusy=true;
    const form=document.getElementById('templateForm'),controls=form?[...form.querySelectorAll('input,button')].filter(el=>!el.disabled):[];
    controls.forEach(el=>{el.disabled=true;});
    try{return await fn();}finally{state.templateBusy=false;controls.forEach(el=>{el.disabled=false;});}
  }


  function setStatus(e){
    if(e.manual&&e.deleted)return 'Будет удалено при сохранении';
    if(e.manual&&e.dirty)return 'Локальные изменения';
    const labels={empty:'',waiting:'Ожидает сохранения',saving:'Сохраняется…',saved:'Сохранено',error:'Ошибка сохранения',invalid:e.error?.message||'Проверьте поля',conflict:'Изменено на сервере','storage-error':'Локальное хранилище недоступно или изменилось. Скопируйте введённые значения перед перезапуском.',deleted:''};
    return labels[e.status]||'';
  }
  function findSetForm(e){
    return [...view.querySelectorAll('.setForm')].find(f=>f.dataset.workout===e.workout&&f.dataset.we===e.exercise&&Number(f.dataset.number)===e.number);
  }
  function setChanged(e){
    const key='workout:'+e.workout,b=cache.peek(key);
    if(e.server){invalidateHistory();if(b)cache.set(key,{...b,sets:[...b.sets.filter(s=>s.Set_ID!==e.server.Set_ID),e.server]});delete e.server;}
    if(b&&e.status==='deleted')cache.set(key,{...b,sets:b.sets.filter(s=>s.Set_ID!==e.setId)});
    if(state.screen!=='workout'||state.workoutId!==e.workout)return;
    const f=findSetForm(e);if(!f)return;
    if(e.status==='deleted'){f.remove();return;}
    const status=f.querySelector('.set-status');if(status)status.textContent=setStatus(e);
    for(const input of f.querySelectorAll('input')){
      if(document.activeElement!==input&&e.values[input.name]!==undefined&&input.value!==e.values[input.name])input.value=e.values[input.name];
      input.setAttribute('aria-invalid',String(e.status==='invalid'&&e.error?.field===input.name));
    }
    const retry=f.querySelector('[data-do="retry-set"]');if(retry)retry.hidden=!['error','invalid'].includes(e.status);
    for(const b of f.querySelectorAll('[data-conflict]'))b.hidden=e.status!=='conflict';
  }
  function setRowHtml(id,we,n,saved,editable){
    const e=editable?queue.hydrate(id,we,n,saved):null,v=editable?e.values:window.TrainingDiarySetSync.valuesOf(saved);
    if(!editable)return '<div class="set-entry"><strong>Подход '+n+'</strong> · '+esc(v.reps)+' повт. · '+esc(v.weight===''?'вес не указан':v.weight+' кг')+
      (v.rest!==''?' · '+esc(v.rest)+' сек':'')+(v.rir!==''?' · RIR '+esc(v.rir):'')+(v.comment?'<div class="note">'+esc(v.comment)+'</div>':'')+'</div>';
    const attrs=' data-workout="'+esc(id)+'" data-we="'+esc(we)+'" data-number="'+n+'"';
    const step=(f,d,label)=>'<button type="button" class="step" data-do="step-set" data-field="'+f+'" data-delta="'+d+'">'+label+'</button>';
    const quick=(f,n)=>'<button type="button" class="step" data-do="quick-set" data-field="'+f+'" data-value="'+n+'">'+n+'</button>';
    const input=(f,attrs,placeholder)=>'<input name="'+f+'" '+attrs+' placeholder="'+placeholder+'" value="'+esc(v[f])+'" aria-label="'+placeholder+'">';
    return '<form class="setForm stack set-entry"'+attrs+'><span class="set-label">Подход '+n+'</span><div class="set-fields">'+
      '<div class="set-field"><span>Повторения</span><div class="set-control">'+step('reps',-1,'−')+input('reps','type="number" min="1" step="1" inputmode="numeric"','Повторения')+step('reps',1,'+')+'</div></div>'+
      '<div class="set-field"><span>Вес, кг</span>'+input('weight','type="number" min="0" step="any" inputmode="decimal"','Вес кг')+
      '<div class="set-quick">'+step('weight',-5,'−5')+step('weight',-1,'−1')+step('weight',1,'+1')+step('weight',5,'+5')+'</div></div></div>'+
      '<details '+(e.details?'open':'')+'><summary>Отдых, RIR, комментарий</summary><div class="set-extra">'+
      '<div class="set-field"><span>Отдых, сек</span><div class="set-control">'+input('rest','type="number" min="0" step="1" inputmode="numeric"','Отдых, сек')+step('rest',-10,'−10')+step('rest',10,'+10')+'</div>'+
      '<div class="set-quick">'+quick('rest',60)+quick('rest',90)+quick('rest',120)+'</div></div>'+
      '<div class="set-field"><span>RIR</span><div class="set-control">'+input('rir','type="number" min="0" max="10" step="1" inputmode="numeric"','RIR')+step('rir',-1,'−1')+step('rir',1,'+1')+'</div>'+
      '<div class="set-quick">'+quick('rir',1)+quick('rir',2)+quick('rir',3)+'</div></div>'+
      '<div class="set-field"><span>Комментарий</span>'+input('comment','type="text" maxlength="1000"','Комментарий')+'</div></div></details>'+
      '<div class="set-meta"><span class="set-status" role="status">'+esc(setStatus(e))+'</span>'+
      '<button type="button" class="link-button" data-do="retry-set" '+(!['error','invalid'].includes(e.status)?'hidden':'')+'>Повторить</button>'+
      '<button type="button" class="link-button" data-do="resolve-server" data-conflict '+(e.status!=='conflict'?'hidden':'')+'>С сервера</button>'+
      '<button type="button" class="link-button" data-do="resolve-local" data-conflict '+(e.status!=='conflict'?'hidden':'')+'>Мой вариант</button>'+
      '<button type="button" class="link-button danger-text" data-do="delete-set">Удалить</button></div></form>';
  }
  function exerciseCard(id,x,bundle){
    const we=x.WorkoutExercise_ID,saved=bundle.sets.filter(s=>s.WorkoutExercise_ID===we);
    const editable=bundle.workout['Статус']==='В процессе'||state.editWorkout===id;
    const planned=(state.plans.get(id)||{})[we]||0;
    const numbers=new Set([...(editable?[1]:[]),...saved.map(s=>Number(s['Номер подхода']))]);
    if(editable)for(let n=1;n<=Math.min(planned,30);n++)numbers.add(n);
    if(editable)for(const e of queue.entries.values())if(e.workout===id&&e.exercise===we&&(e.dirty||e.pending))numbers.add(e.number);
    const rows=[...numbers].sort((a,b)=>a-b).map(n=>setRowHtml(id,we,n,saved.find(s=>Number(s['Номер подхода'])===n),editable)).join('');
    return '<section class="card workout-card" data-card="'+esc(we)+'"><h2>'+esc(x['Название на момент тренировки'])+
      '</h2><div class="previous-results" data-previous="'+esc(we)+'"></div><div class="set-entries">'+rows+'</div>'+(editable?'<button class="link-button" data-do="extra-set" data-we="'+esc(we)+'">+ Подход</button>':'')+'</section>';
  }
  function drawWorkout(id,bundle){
    const active=bundle.workout['Статус']==='В процессе';
    const completed=bundle.workout['Статус']==='Завершена',editing=state.editWorkout===id;
    view.innerHTML='<div class="workout-head"><strong>'+esc(bundle.workout.Название)+'</strong>'+(editing?'<p class="note">Редактирование завершённой тренировки</p>':'')+'<div class="inline-actions spaced">'+
      (active?'<button class="primary" data-do="finish">Завершить</button><button class="danger" data-do="cancel-workout" data-id="'+esc(id)+'">Отменить</button>':'<span class="pill">'+esc(bundle.workout['Статус'])+'</span>'+
      (completed?(editing?'<button class="primary" data-do="save-completed">Сохранить изменения</button><button class="secondary" data-do="cancel-edit">Отмена</button>':'<button class="secondary" data-do="edit-completed">Редактировать</button>'+([...queue.entries.values()].some(e=>e.workout===id&&e.manual&&(e.dirty||e.pending))?'<span class="note">Есть локальные изменения</span>':'')):'') )+
      '<button class="link-button" data-do="home">Главная</button></div></div><div id="workoutCards">'+
      bundle.exercises.slice().sort((a,b)=>a['Порядок']-b['Порядок']).map(x=>exerciseCard(id,x,bundle)).join('')+'</div><div id="pendingAdditions"></div>'+
      (active?'<button class="secondary add-exercise-button" data-do="add-workout-exercise">+ Упражнение</button>':'');painted();
    if(finishing.has(id))for(const f of view.querySelectorAll('.setForm'))for(const el of f.querySelectorAll('input,button'))el.disabled=true;
    if(active){loadPrevious(id);drawPendingAdditions(id);}
  }
  function redrawWorkoutInPlace(id,bundle){
    const y=window.scrollY;drawWorkout(id,bundle);
    if(Number.isFinite(y))window.scrollTo(0,y);
  }
  function drawPendingAdditions(id){
    if(state.screen!=='workout'||state.workoutId!==id)return;
    const el=document.getElementById('pendingAdditions');if(!el)return;
    el.innerHTML=Object.entries(localState.value.operations).filter(([k,v])=>k.startsWith('add:')&&v.payload?.Workout_ID===id)
      .map(([,v])=>'<p class="note">'+esc(v.payload['Название на момент тренировки'])+' · результат отправки не подтверждён <button class="link-button" data-do="retry-add-exercise" data-id="'+esc(v.payload.Exercise_ID)+'">Повторить</button></p>').join('');
  }
  const previousKeys=new Set();
  function invalidateHistory(){
    for(const k of previousKeys)cache.invalidate(k);
    previousKeys.clear();
    for(const k of state.historyKeys||[])cache.invalidate(k);
  }
  function loadPrevious(id){
    const key='previous:'+id;previousKeys.add(key);
    const paint=data=>{
      if(state.screen!=='workout'||state.workoutId!==id||!data?.results)return;
      for(const el of view.querySelectorAll('[data-previous]')){
        const r=data.results[el.dataset.previous];
        el.innerHTML=r?'<details><summary>Предыдущий результат · '+esc(new Date(r.date).toLocaleDateString('ru-RU'))+' · '+esc(v6.summarize(r.sets))+'</summary>'+
          r.sets.map(s=>'<p class="note">'+esc(s['Повторения'])+' повт. · '+esc(s['Вес, кг']===''||s['Вес, кг']==null?'вес не указан':s['Вес, кг']+' кг')+
          (s['Отдых, сек']!==''&&s['Отдых, сек']!=null?' · '+esc(s['Отдых, сек'])+' сек':'')+
          (s.RIR!==''&&s.RIR!=null?' · RIR '+esc(s.RIR):'')+(s.Комментарий?' · '+esc(s.Комментарий):'')+'</p>').join('')+'</details>':'<span class="note">Нет предыдущих результатов</span>';
      }
    };
    const cached=cache.peek(key);if(cached)paint(cached);
    if(!cache.fresh(key,TTL))cache.load(key,()=>api('workout.previous',{Workout_ID:id})).then(paint).catch(()=>{});
  }
  function showWorkout(id){
    if(state.workoutId!==id)state.editWorkout=null;
    const ticket=enter('workout','Тренировка');state.workoutId=id;
    const key='workout:'+id,cached=cache.peek(key);
    const accept=b=>{if(state.pendingPlans.has(id)){state.plans.set(id,core.planForSnapshots(b.exercises,state.pendingPlans.get(id)));state.pendingPlans.delete(id);persistPlans();}};
    if(cached){state.metrics.hits++;accept(cached);drawWorkout(id,cached);}else loading();
    if(cache.fresh(key,TTL))return;
    cache.load(key,()=>api('workout.open',{Workout_ID:id})).then(b=>{accept(b);if(screens.current(ticket)&&!cached)drawWorkout(id,b);})
      .catch(e=>{if(screens.current(ticket)){notify(message(e),true);if(!cached)view.innerHTML=empty('Тренировку открыть не удалось.');}});
  }
  function currentBundle(){return cache.peek('workout:'+state.workoutId);}
  function addExtraSet(we){
    const id=state.workoutId,b=currentBundle();if(!b||finishing.has(id))return;
    const rows=[...queue.entries.values()].filter(e=>e.workout===id&&e.exercise===we);
    const saved=b.sets.filter(s=>s.WorkoutExercise_ID===we);
    const n=Math.max(0,...rows.map(e=>e.number),...saved.map(s=>Number(s['Номер подхода'])))+1;
    const previous=rows.find(e=>e.number===n-1)?.values.weight||String(saved.find(s=>Number(s['Номер подхода'])===n-1)?.['Вес, кг']??'');
    queue.add(id,we,n,previous);
    const card=[...view.querySelectorAll('[data-card]')].find(el=>el.dataset.card===we);
    if(card)card.querySelector('.set-entries').insertAdjacentHTML('beforeend',setRowHtml(id,we,n,null,true));
  }
  async function addWorkoutExercise(exercise) {
    const id = state.workoutId, key = 'workout:' + id, bundle = cache.peek(key);
    if (!bundle||finishing.has(id)) return;
    if (busy.pending.has('add-exercise:' + id)) { notify('Дождитесь добавления упражнения.', true); return; }
    const ticket = screens.version;
    await busy.run('add-exercise:' + id, async () => {
      const marker=client.createRequestId(),cards=document.getElementById('workoutCards');
      if(screens.current(ticket)&&cards)cards.insertAdjacentHTML('beforeend','<section class="card workout-card muted" data-pending-exercise="'+esc(marker)+'">'+esc(exercise.Название)+' · Сохраняется…</section>');
      try{
      const opKey='add:'+id+':'+exercise.Exercise_ID;
      const op=localState.value.operations[opKey]||{payload:{Workout_ID:id,Exercise_ID:exercise.Exercise_ID,
        'Название на момент тренировки':exercise.Название,'Порядок':Math.max(0,...bundle.exercises.map(x=>Number(x['Порядок'])))+1}};
      localState.value.operations[opKey]=op;
      const requestId=localIntent(op,JSON.stringify(op.payload));saveLocal();
      let row;
      try{row=await apiRequest('workoutExercises.create',op.payload,true,requestId);}
      catch(e){if(definiteFailure(e)){delete localState.value.operations[opKey];saveLocal();}throw e;}
      delete localState.value.operations[opKey];saveLocal();
      const latest = cache.peek(key) || bundle;
      const updated = { ...latest, exercises: [...latest.exercises.filter(x => x.WorkoutExercise_ID !== row.WorkoutExercise_ID), row] };
      cache.set(key, updated);
      invalidateHistory();
      if (screens.current(ticket)&&![...view.querySelectorAll('[data-card]')].some(el=>el.dataset.card===row.WorkoutExercise_ID))
        document.getElementById('workoutCards').insertAdjacentHTML('beforeend', exerciseCard(id,row,updated));
      if(screens.current(ticket))loadPrevious(id);
      notify('Упражнение добавлено.');
      }finally{
        if(screens.current(ticket))for(const el of document.querySelectorAll('[data-pending-exercise]'))if(el.dataset.pendingExercise===marker)el.remove();
        drawPendingAdditions(id);
      }
    });
  }
  function acceptStarted(result) {
    if(!hasId(result?.workout?.Workout_ID))throw {code:'START_RESULT_UNKNOWN'};
    const w=result.workout;updateWorkout(w);
    if(result.plannedSets){state.plans.set(w.Workout_ID,result.plannedSets);persistPlans();}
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
    const op=localState.value.operations['start:'+id]||{date:new Date().toISOString()};
    localState.value.operations['start:'+id]=op;
    const requestId=localIntent(op,key);saveLocal();const date=op.date;
    try{
      const result=await apiRequest('workouts.startFromTemplate',{Template_ID:id,'Дата и время начала':date},true,requestId);
      const w=acceptStarted(result);delete localState.value.operations['start:'+id];saveLocal();
      if(!result.plannedSets){
        try{const rows=cache.peek(key)||await cache.load(key,()=>pages('templateExercises.list',{Template_ID:id}));state.pendingPlans.set(w.Workout_ID,rows);}
        catch(_){notify('Тренировка запущена. План загрузить не удалось.',true);}
      }
      if(screens.current(ticket))showWorkout(w.Workout_ID);
    }catch(e){if(definiteFailure(e)){delete localState.value.operations['start:'+id];saveLocal();}throw e;}
  }
  async function startOneOff() {
    const p=templatePayload();if(!p)return;
    const ticket=screens.version,d=state.template,signature='today:'+JSON.stringify(p);
    if(d.intent&&d.intent.signature!==signature)throw {code:'START_RESULT_UNKNOWN'};
    const requestId=localIntent(d,signature);
    if(!d.intent.date)d.intent.date=new Date().toISOString();
    persistTemplate();
    try{
      const result=await apiRequest('workouts.createWithExercises',{Название:p.name,'Дата и время начала':d.intent.date,Упражнения:p.rows},true,requestId);
      const w=acceptStarted(result);clearTemplate(d);delete d.intent;
      if(screens.current(ticket))showWorkout(w.Workout_ID);
    }catch(e){if(definiteFailure(e)){delete d.intent;persistTemplate();}throw e;}
  }

  function showHistory() {
    const ticket = enter('history', 'История', 'history');
    const f=state.historyFilter||{query:'',period:'all',templateId:'',exerciseId:'',status:'visible'};
    state.historyFilter=f;const offset=state.historyOffset||0;
    const options=(rows,id,label,selected)=>'<option value="">Все</option>'+rows.filter(r=>hasId(r[id])).map(r=>'<option value="'+esc(r[id])+'" '+(r[id]===selected?'selected':'')+'>'+esc(r[label])+'</option>').join('');
    view.innerHTML='<form id="historyFilter" class="card stack"><label class="field">Название<input name="query" maxlength="200" value="'+esc(f.query)+'"></label>'+
      '<label class="field">Период<select name="period">'+[['all','Всё время'],['month','Текущий месяц'],['30days','Последние 30 дней']].map(([v,l])=>'<option value="'+v+'" '+(f.period===v?'selected':'')+'>'+l+'</option>').join('')+'</select></label>'+
      '<label class="field">Шаблон<select name="templateId">'+options(cache.peek('templates')||[],'Template_ID','Название',f.templateId)+'</select></label>'+
      '<label class="field">Упражнение<select name="exerciseId">'+options(cache.peek('exercises')||[],'Exercise_ID','Название',f.exerciseId)+'</select></label>'+
      '<label class="field">Статус<select name="status">'+[['visible','Без отменённых'],['all','Все'],['В процессе','В процессе'],['Завершена','Завершена'],['Отменена','Отменена'],['Запланирована','Запланирована']].map(([v,l])=>'<option value="'+v+'" '+(f.status===v?'selected':'')+'>'+l+'</option>').join('')+'</select></label>'+
      '<button class="secondary" type="submit">Применить фильтры</button></form><div id="historyResults"></div>';
    const key='history:'+JSON.stringify([f,offset]);(state.historyKeys||=new Set()).add(key);
    const paint=page=>{
      if(!screens.current(ticket))return;
      const el=document.getElementById('historyResults');if(!el)return;
      el.innerHTML=(page.records.length?page.records.map(w=>'<article class="card"><div class="section-title"><strong>'+esc(w.Название)+'</strong><span class="pill">'+esc(w['Статус'])+'</span></div>'+
        '<p class="muted">'+esc(new Date(w['Дата и время начала']).toLocaleString('ru-RU'))+'</p><p class="note">Упражнений: '+esc(w.exerciseCount)+' · Выполнено подходов: '+esc(w.setCount)+'</p>'+
        '<button class="secondary" data-do="open-workout" data-id="'+esc(w.Workout_ID)+'">Открыть</button></article>').join(''):empty('Тренировок по выбранным условиям нет.'))+
        '<div class="inline-actions"><button class="secondary" data-do="history-prev" '+(offset===0?'disabled':'')+'>Назад</button><button class="secondary" data-do="history-next" '+(offset+page.records.length>=page.total?'disabled':'')+'>Далее</button></div>';
      painted();
    };
    const cached=cache.peek(key);if(cached)paint(cached);else document.getElementById('historyResults').innerHTML='<div class="loading">Загрузка…</div>';
    if(!cache.fresh(key,TTL))cache.load(key,()=>api('history.list',{...f,limit:20,offset})).then(paint).catch(e=>{if(screens.current(ticket))notify(message(e),true);});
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
    const pending=[...queue.entries.values()].filter(e=>e.dirty||e.pending).length;
    const drafts=Object.keys(localState.value.templates).length+Object.keys(localState.value.exercises).length;
    const manual=[...new Set([...queue.entries.values()].filter(e=>e.manual&&(e.dirty||e.pending)).map(e=>e.workout))];
    view.innerHTML = '<article class="card"><h2>Staging-профиль</h2><p class="muted">Подключение: '+(navigator.onLine===false||state.connection==='offline'?'нет связи':'авторизован')+
      '</p><p class="muted">Ожидают сохранения: '+pending+' · Локальных черновиков: '+drafts+'</p><div class="inline-actions"><button class="secondary" data-do="retry-sync">Повторить отправку</button><button class="secondary" data-do="templates">Избранные шаблоны</button></div>'+
      manual.map(w=>'<p class="note">Черновик завершённой тренировки <button class="link-button" data-do="open-workout" data-id="'+esc(w)+'">Открыть</button></p>').join('')+
      (ownSheetUrl?'<p><a class="link-button" href="'+esc(ownSheetUrl)+'" target="_blank" rel="noopener noreferrer">Открыть свою таблицу</a></p>':'')+
      '<p class="note">Избранное и черновики хранятся на этом устройстве.</p><p class="note">Версия 6 · Staging</p></article>'+
      '<details class="card"><summary>Диагностика производительности</summary><p class="muted">Запросов API: ' + state.metrics.count +
      ' · среднее время ' + (state.metrics.count ? Math.round(state.metrics.ms / state.metrics.count) : 0) +
      ' мс</p><p class="muted">Попаданий в кеш: ' + state.metrics.hits + '</p><p class="muted">Последний экран: ' + esc(state.metrics.lastScreen?.name||'—') + ' · ' + (state.metrics.lastScreen?.ms??'—') + ' мс</p></article>' +
      '<section><h2>Запросы</h2>' + Object.entries(state.metrics.actions).map(([name,m])=>'<p class="note">'+esc(name)+' · '+m.count+' запросов · последний '+m.lastMs+' мс · сервер '+(m.serverMs??'—')+' мс</p>').join('') + '</section></details><button class="secondary" data-do="check-session">Проверить подключение</button>';
  }
  view.addEventListener('input', e => {
    const el = e.target;
    if (el.id === 'exerciseSearch') document.getElementById('exerciseList').innerHTML = exerciseCards(el.value);
    if (el.id === 'templateName' && state.template){state.template.name=el.value;persistTemplate();}
    if (el.matches('[data-sets]') && state.template){state.template.rows[Number(el.dataset.sets)].sets=el.value;persistTemplate();}
    const form=el.closest('.setForm');
    if(form&&el.name&&!finishing.has(form.dataset.workout))editSet(form,el.name,el.value);
  });
  view.addEventListener('toggle',e=>{
    const f=e.target.closest('.setForm');if(!f||!queue)return;
    const row=queue.get(f.dataset.workout,f.dataset.we,Number(f.dataset.number));
    if(row){row.details=e.target.open;try{queue.persist();}catch(_){notify('Не удалось сохранить локальный черновик.',true);}}
  },true);
  function editSet(f,field,value){
    try{queue.edit(f.dataset.workout,f.dataset.we,Number(f.dataset.number),field,value,state.editWorkout===f.dataset.workout);}
    catch(e){notify(e.code==='LOCAL_STORAGE_CONFLICT'?'Черновики изменились в другой вкладке. Скопируйте введённые значения перед перезапуском.':'Локальное хранилище недоступно. Проверьте свободное место.',true);}
  }
  view.addEventListener('submit', e => {
    e.preventDefault(); const f = e.target;
    if (f.id === 'templateForm') return guardedButton(f.querySelector('[type=submit]'), 'save-template', ()=>templateAction(saveTemplate));
    if(f.id==='historyFilter'){
      const e=f.elements;state.historyFilter={query:e.query.value,period:e.period.value,templateId:e.templateId.value,exerciseId:e.exerciseId.value,status:e.status.value};
      state.historyOffset=0;showHistory();return;
    }
    if (f.matches('.setForm')) return;
    if (f.id === 'freeWorkoutForm') return guardedButton(f.querySelector('[type=submit]'), 'free-workout', async () => {
      const ticket = screens.version, name=f.elements.name.value.trim();
      const op=localState.value.operations.free||{name,date:new Date().toISOString()};
      if(op.name!==name)throw {code:'START_RESULT_UNKNOWN'};
      localState.value.operations.free=op;const requestId=localIntent(op,name);saveLocal();
      try{
        const w = await apiRequest('workouts.create', { 'Дата и время начала': op.date, Название:name, 'Статус': 'В процессе' }, true,requestId);
        delete localState.value.operations.free;saveLocal();updateWorkout(w); if (screens.current(ticket)) showWorkout(w.Workout_ID);
      }catch(e){if(definiteFailure(e)){delete localState.value.operations.free;saveLocal();}throw e;}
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
      case 'step-set': case 'quick-set': {
        const f=b.closest('.setForm');if(!f||finishing.has(f.dataset.workout))return;
        const field=b.dataset.field,input=f.querySelector('[name="'+field+'"]');if(!input)return;
        const max=field==='rir'?10:Infinity;
        const value=action==='quick-set'?Number(b.dataset.value):Math.max(field==='reps'?1:0,Math.min(max,Math.round(((Number(input.value)||0)+Number(b.dataset.delta))*1000000)/1000000));
        input.value=String(value);editSet(f,field,input.value);return;
      }
      case 'retry-set': {
        const f=b.closest('.setForm');if(!f)return;
        return queue.save(window.TrainingDiarySetSync.keyOf(f.dataset.workout,f.dataset.we,Number(f.dataset.number))).catch(err=>notify(message(err),true));
      }
      case 'delete-set': {
        const f=b.closest('.setForm');if(!f||finishing.has(f.dataset.workout)||!window.confirm('Удалить этот подход?'))return;
        try{queue.remove(f.dataset.workout,f.dataset.we,Number(f.dataset.number));if(!queue.get(f.dataset.workout,f.dataset.we,Number(f.dataset.number)))f.remove();}
        catch(_){notify('Не удалось сохранить локальный черновик.',true);}return;
      }
      case 'resolve-server': case 'resolve-local': return run('resolve-set',async()=>{
        const f=b.closest('.setForm');if(!f)return;
        const w=f.dataset.workout,x=f.dataset.we,n=Number(f.dataset.number);
        const latest=await apiRequest('workout.open',{Workout_ID:w});
        const server=latest.sets.find(s=>s.WorkoutExercise_ID===x&&Number(s['Номер подхода'])===n)||null;
        if(!window.confirm(action==='resolve-local'?'Заменить серверную версию вашими значениями?':'Принять серверную версию и отменить локальные изменения?'))return;
        queue.resolve(w,x,n,server,action==='resolve-local');
        cache.set('workout:'+w,latest);
        if(state.screen==='workout'&&state.workoutId===w){
          const row=queue.get(w,x,n);if(row){const input=f.querySelectorAll('input');for(const el of input)if(row.values[el.name]!==undefined)el.value=row.values[el.name];}
        }
      });
      case 'home': return showHome();
      case 'retry-init': return init();
      case 'templates': return showTemplates();
      case 'exercises': return showExercises();
      case 'new-template': return showTemplateEditor(null);
      case 'edit-template': {
        const t=(cache.peek('templates')||[]).find(t=>t.Template_ID===id);
        if(t)return showTemplateEditor(t);notify('Шаблон не найден в справочнике.',true);return;
      }
      case 'resume-template': {
        const d=localState.value.templates[id];if(d)return showTemplateEditor(d.id?{Template_ID:d.id,Название:d.name}:null);return;
      }
      case 'discard-template':
        if(window.confirm('Удалить локальный черновик? Уже отправленные запросы это не отменит.')){delete localState.value.templates[id];saveLocal();showHome();}return;
      case 'favorite-template':
        if(!localState.favorite(id)){notify('Можно выбрать до трёх шаблонов.',true);return;}return showTemplates();
      case 'favorite-up': case 'favorite-down':
        localState.moveFavorite(id,action==='favorite-up'?-1:1);return showTemplates();
      case 'template-add': return pickExercise(x => { state.template.rows.push({ exerciseId: x.Exercise_ID, sets: 3 }); persistTemplate();drawTemplateRows(); });
      case 'template-pick': return pickExercise(x => { state.template.rows[i].exerciseId = x.Exercise_ID; persistTemplate();drawTemplateRows(); });
      case 'row-remove': state.template.rows.splice(i,1);persistTemplate();return drawTemplateRows();
      case 'row-step': {
        const r=state.template.rows[i];if(!r)return;
        r.sets=Math.max(1,Math.min(30,(Number(r.sets)||1)+Number(b.dataset.delta)));persistTemplate();return drawTemplateRows();
      }
      case 'row-up': case 'row-down': {
        const j = i + (action === 'row-up' ? -1 : 1), rows = state.template.rows;
        if (j >= 0 && j < rows.length) [rows[i],rows[j]] = [rows[j],rows[i]];
        persistTemplate();return drawTemplateRows();
      }
      case 'history-prev': case 'history-next':
        state.historyOffset=Math.max(0,(state.historyOffset||0)+(action==='history-next'?20:-20));return showHistory();
      case 'today-template': return run('today-template', ()=>templateAction(startOneOff));
      case 'start-template': return run('start:' + id, () => startTemplate(id));
      case 'free-workout': {
        enter('freeStart','Свободная тренировка');
        view.innerHTML = '<form id="freeWorkoutForm" class="stack"><label class="field card">Название<input name="name" required maxlength="200" value="'+esc(localState.value.operations.free?.name||'Свободная тренировка')+'"></label><button class="primary" type="submit">Начать</button><button type="button" class="link-button" data-do="home">Отмена</button></form>'; return;
      }
      case 'open-workout': return showWorkout(id);
      case 'cancel-workout': return run('cancel:'+id,async()=>{
        if(!window.confirm('Отменить тренировку? Записанные подходы останутся в истории.'))return;
        const ticket=screens.version;finishing.add(id);
        let result;
        try{await queue.flush(id);result=await api('workouts.cancel',{Workout_ID:id},true);}
        finally{finishing.delete(id);}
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
      case 'retry-add-exercise': {
        const op=localState.value.operations['add:'+state.workoutId+':'+id];
        if(op)return run('retry-add:'+id,()=>addWorkoutExercise({Exercise_ID:id,Название:op.payload['Название на момент тренировки']}));
        return;
      }
      case 'extra-set': return addExtraSet(b.dataset.we);
      case 'edit-completed': {
        const w=state.workoutId,bundle=currentBundle();if(!bundle||bundle.workout['Статус']!=='Завершена')return;
        try{queue.holdManual(w);}catch(_){notify('Не удалось сохранить локальный черновик.',true);return;}
        state.editWorkout=w;return redrawWorkoutInPlace(w,bundle);
      }
      case 'cancel-edit': {
        const w=state.workoutId;
        if(!window.confirm('Отменить неподтверждённые изменения? Уже сохранённые изменения останутся.'))return;
        try{queue.discardManual(w);state.editWorkout=null;redrawWorkoutInPlace(w,currentBundle());}
        catch(_){notify('Результат отправки неизвестен. Сначала повторите сохранение.',true);}return;
      }
      case 'save-completed': return run('save-completed:'+state.workoutId,async()=>{
        const w=state.workoutId,ticket=screens.version;finishing.add(w);
        const controls=[...view.querySelectorAll('.setForm')].flatMap(f=>[...f.querySelectorAll('input,button')]);
        controls.forEach(el=>{el.disabled=true;});
        try{
          await queue.flush(w,true);invalidateHistory();
          if(screens.current(ticket)){state.editWorkout=null;redrawWorkoutInPlace(w,currentBundle());}notify('Изменения сохранены.');
        }catch(e){if(e.code==='INVALID_SET'&&e.entry){findSetForm(e.entry)?.querySelector('[name="'+e.entry.error.field+'"]')?.focus();notify(e.entry.error.message,true);}
          else notify('Сохранена только подтверждённая часть. Повторите отправку. '+message(e),true);}
        finally{finishing.delete(w);controls.forEach(el=>{el.disabled=false;});}
      });
      case 'finish': return run('finish:' + state.workoutId, async () => {
        const workoutId=state.workoutId,ticket=screens.version;
        if(busy.pending.has('add-exercise:'+workoutId)){notify('Дождитесь добавления упражнения.',true);return;}
        finishing.add(workoutId);
        const inputs=[...view.querySelectorAll('.setForm')].flatMap(f=>[...f.querySelectorAll('input,button')]);
        inputs.forEach(el=>{el.disabled=true;});
        try{
          await queue.flush(workoutId);
          const result=await api('workouts.finish',{Workout_ID:workoutId},true);
          updateWorkout(result);const key='workout:'+workoutId,bundle=cache.peek(key);
          if(bundle)cache.set(key,{...bundle,workout:{...bundle.workout,...result}});
          if(screens.current(ticket))showHome();
          notify('Тренировка завершена.');
        }catch(e){
          if(e.code==='INVALID_SET'&&e.entry){
            const f=findSetForm(e.entry),field=f?.querySelector('[name="'+e.entry.error.field+'"]');
            if(field){field.disabled=false;field.focus();}notify(e.entry.error.message,true);
          }else notify('Завершение остановлено. Проверьте сохранение подходов и повторите. '+message(e),true);
        }finally{
          finishing.delete(workoutId);inputs.forEach(el=>{el.disabled=false;});
          if(state.screen==='workout'&&state.workoutId===workoutId)
            for(const f of view.querySelectorAll('.setForm'))for(const el of f.querySelectorAll('input,button'))el.disabled=false;
        }
      });
      case 'check-session': return run('session', async () => { const s = await api('session.check'); notify(s.tableAvailable && s.authenticated ? 'Подключение подтверждено.' : 'Проверка не пройдена.', !s.tableAvailable); });
      case 'retry-sync': queue.resume();notify('Повторная отправка запущена для активных тренировок.');return;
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
  for(const root of [nav,view])root.addEventListener('click',e=>{
    const b=e.target.closest('[data-tab],[data-do]'),w=state.editWorkout;
    if(!b||!w||!['home','templates','open-workout','free-workout','new-template','exercises'].includes(b.dataset.do)&&!b.dataset.tab)return;
    if([...queue.entries.values()].some(r=>r.workout===w&&r.manual&&(r.dirty||r.pending))&&
       !window.confirm('Выйти из редактирования? Локальные изменения останутся на устройстве.')){e.preventDefault();e.stopImmediatePropagation();}
  },true);
  function persistPlans(){
    if(!localStore||!planKey)return;
    try{localStore.setItem(planKey,JSON.stringify([...state.plans]));}catch(_){notify('Не удалось сохранить план на устройстве.',true);}
  }
  function initSetQueue(verifiedId,draftScope){
    const user=JSON.parse(new URLSearchParams(tg.initData).get('user'));
    if(typeof verifiedId!=='string'||String(user?.id)!==verifiedId||typeof draftScope!=='string'||!/^[a-f0-9]{64}$/.test(draftScope))throw {code:'INVALID_SERVER_RESPONSE'};
    const key='trainingdiary:staging:v1:'+encodeURIComponent(cfg.apiUrl)+':'+draftScope;
    try{
      localStore=window.localStorage;localStore.setItem(key+':probe','1');localStore.removeItem(key+':probe');
    }catch(_){
      const memory=new Map();localStore={getItem:k=>memory.get(k)||null,setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)};
      notify('Хранилище недоступно. Черновики сохраняются только до закрытия приложения.',true);
    }
    planKey=key+':plans';
    try{localState=new v6.LocalState(localStore,key+':v6');}
    catch(_){throw {code:'LOCAL_STORAGE_ERROR'};}
    try{for(const [id,plan] of JSON.parse(localStore.getItem(planKey)||'[]'))if(hasId(id)&&plan&&typeof plan==='object')state.plans.set(id,plan);}catch(_){}
    queue=new window.TrainingDiarySetSync.SetQueue({
      storage:localStore,key:key+':sets',scope:draftScope,id:()=>client.createRequestId(),changed:setChanged,
      send:(action,data,id)=>apiRequest(action,data,false,id),now:(fn,ms)=>setTimeout(fn,ms),clear:t=>clearTimeout(t)
    });
    if(queue.storageError)notify('Не удалось прочитать локальные черновики.',true);
    queue.resume();
  }
  window.addEventListener('online',()=>{if(queue){if(checkScope())queue.resume();}else if(tg?.initData)init();});
  window.addEventListener('offline',()=>{state.connection='offline';if(state.screen==='profile')showProfile();});
  window.addEventListener('beforeunload',e=>{
    if(state.editWorkout&&queue&&[...queue.entries.values()].some(r=>r.workout===state.editWorkout&&r.manual&&(r.dirty||r.pending))){
      e.preventDefault();e.returnValue='';
    }
  });
  document.addEventListener('visibilitychange', () => { if (sessionScope) checkScope(); });
  async function init() {
    if(booting||queue)return;
    if (tg && typeof tg.expand === 'function') tg.expand();
    if (!tg || !tg.initData) { connection.textContent = 'Откройте из Telegram'; view.innerHTML = empty('Запустите приложение через staging-бота.'); return; }
    if (!cfg || cfg.environment !== 'staging' || !/^https:\/\/script\.google\.com\/macros\/s\/[^/]+\/exec$/.test(cfg.apiUrl) || cfg.apiUrl.includes('PASTE_')) {
      connection.textContent = 'Staging не настроен'; view.innerHTML = empty('Проверьте staging/config.js.'); return;
    }
    sessionScope = scope();
    if (!sessionScope) { connection.textContent = 'Нет данных пользователя'; view.innerHTML = empty('Откройте приложение из Telegram.'); return; }
    client = window.TrainingDiaryStagingApi.createClient({ url: cfg.apiUrl, telegramWebApp: tg });
    booting=true;
    try {
      const b = await api('bootstrap',{includeHistory:false});
      if (!b.authenticated || !b.tableAvailable || b.environment !== 'staging') throw { code: 'INVALID_SERVER_RESPONSE' };
      initSetQueue(b.verifiedTelegramId,b.draftScope);
      ownSheetUrl=v6.safeSheetUrl(b.spreadsheetUrl);
      for (const key of Object.keys(lists)) {
        const page = b[key]; if (!page || !Array.isArray(page.records)) throw { code: 'INVALID_SERVER_RESPONSE' };
        cache.set(key, page.records);
        if (key!=='workouts'&&page.total > page.records.length) {
          const [action, filter] = lists[key];
          cache.load(key, () => pages(action, filter, page)).catch(() => notify('Не удалось загрузить весь список.', true));
        }
      }
      connection.textContent = 'Staging · подключено'; if (tg.ready) tg.ready(); showHome();
    } catch (e) { if(queue){queue.close();queue=null;} connection.textContent = 'Ошибка подключения'; view.innerHTML = empty(message(e))+'<button class="secondary" data-do="retry-init">Повторить подключение</button>'; }
    finally{booting=false;}
  }
  init();
})();

