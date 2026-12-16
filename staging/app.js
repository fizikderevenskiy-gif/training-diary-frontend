(function () {
  'use strict';
  const tg = window.Telegram && window.Telegram.WebApp;
  const cfg = window.TRAINING_DIARY_STAGING_CONFIG;
  const view = document.getElementById('view');
  const title = document.getElementById('screenTitle');
  const connection = document.getElementById('connection');
  const toast = document.getElementById('toast');
  const nav = document.querySelector('.bottom-nav');
  const state = { tab: 'home', screen: 'home', templates: [], exercises: [], muscles: [], workouts: [], selectedExercise: null, activeWorkout: null, workoutExercises: [], sets: {}, editingTemplate: null, editingExercise: null, templateRows: [], showAddWorkoutExercise: false, pendingMutations: Object.create(null) };
  let client;

  const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  function showToast(message, error) { toast.textContent = message; toast.className = 'toast visible' + (error ? ' error' : ''); clearTimeout(showToast.timer); showToast.timer = setTimeout(() => { toast.className = 'toast'; }, 3000); }
  function setTitle(text) { title.textContent = text; }
  function failMessage(error) { const code = error && error.code || 'NETWORK_ERROR'; const known = {MISSING_INIT_DATA:'Откройте приложение из staging-бота.',USER_NOT_REGISTERED:'Пользователь не подключён к staging.',STAGING_DISABLED:'Этот сервер не разрешает staging-действия.',STAGING_CONFIGURATION:'Проверьте защитные настройки staging-сервера.',INVALID_REFERENCE:'Связанная запись не найдена.',INVALID_STATE:'Действие недоступно при текущем статусе.',DUPLICATE_SET:'Подход с таким номером уже есть.',PARTIAL_WRITE:'Выполнена только часть операции. Проверьте копию таблицы перед повтором.',IDEMPOTENCY_CONFLICT:'requestId уже использован для другого запроса.',IDEMPOTENCY_INDETERMINATE:'Предыдущая операция прервалась; повтор заблокирован.',NETWORK_ERROR:'Нет связи с staging-сервером.',INVALID_SERVER_RESPONSE:'Сервер вернул неожиданный ответ.'}; return (known[code] || error.message || 'Операция не выполнена.') + ' [' + code + ']'; }
  async function api(action, payload, mutate) {
    if (!client) throw {code:'SERVER_CONFIGURATION',message:'Staging API не настроен.'};
    const body=payload||{};
    const stableKey=mutate?action+'|'+JSON.stringify(body):'';
    const requestId=mutate?(state.pendingMutations[stableKey]||(state.pendingMutations[stableKey]=client.createRequestId())):undefined;
    const options=requestId?{requestId:requestId}:undefined;
    const response=await client.request('staging.app.'+action,{data:body},options);
    if(mutate)delete state.pendingMutations[stableKey];
    return response.data;
  }
  function loading(text) { view.innerHTML = '<div class="loading">' + esc(text || 'Загрузка…') + '</div>'; }
  function empty(text) { return '<div class="empty">' + esc(text) + '</div>'; }
  function exerciseOptions(selected) { return '<option value="">Выберите упражнение</option>' + state.exercises.filter(x => x['Активно'] === true).map(x => '<option value="' + esc(x.Exercise_ID) + '" ' + (x.Exercise_ID === selected ? 'selected' : '') + '>' + esc(x.Название) + '</option>').join(''); }
  function templateCards(items) { return items.map(t => '<article class="card template-card"><div><strong>' + esc(t.Название) + '</strong><div class="note">' + esc(t.Template_ID) + '</div></div><button class="primary" data-do="start-template" data-id="' + esc(t.Template_ID) + '">Старт</button></article>').join(''); }
  function renderHome() {
    state.screen='home';setTitle('Главная');
    const recent=state.templates.filter(t=>t['Активен']===true).slice(0,3), active=state.workouts.find(w=>w['Статус']==='В процессе');
    view.innerHTML=(active?'<article class="card"><div class="section-title"><h2>Тренировка в процессе</h2><span class="pill">Не завершена</span></div><p class="muted">' + esc(active.Название) + '</p><button class="primary" data-do="continue-workout" data-id="'+esc(active.Workout_ID)+'">Продолжить</button></article>':'')+
      '<section class="card"><div class="section-title"><h2>Быстрый старт</h2><button class="link-button" data-do="go-templates">Все шаблоны</button></div>'+(recent.length?templateCards(recent):empty('Активных шаблонов пока нет. Создайте шаблон или начните свободную тренировку.'))+'</section>'+
      '<div class="actions two"><button class="primary" data-do="free-workout">Свободная тренировка</button><button class="secondary" data-do="new-template">Создать шаблон</button></div>';
  }
  async function refreshHome() {
    loading('Загружаем главную…');
    try { const [t,w,x]=await Promise.all([api('templates.list',{limit:100,offset:0}),api('workouts.list',{Статус:'В процессе',limit:100,offset:0}),api('exercises.list',{activeOnly:false,limit:100,offset:0})]);state.templates=t.records||[];state.workouts=w.records||[];state.exercises=x.records||[];renderHome(); }
    catch(e){showToast(failMessage(e),true);view.innerHTML=empty('Не удалось загрузить главную. Проверьте подключение и повторите.');}
  }
  async function renderTemplates() {
    state.screen='templates';setTitle('Шаблоны');loading('Загружаем шаблоны…');
    try { const result=await api('templates.list',{activeOnly:false,limit:100,offset:0});state.templates=result.records||[];view.innerHTML='<div class="section-title"><h2>Мои шаблоны</h2><button class="primary" data-do="new-template">Создать</button></div>'+(state.templates.length?state.templates.map(t=>'<article class="card"><div class="section-title"><strong>'+esc(t.Название)+'</strong><span class="pill">'+(t['Активен']?'Активен':'Неактивен')+'</span></div><div class="inline-actions"><button class="primary" data-do="start-template" data-id="'+esc(t.Template_ID)+'" '+(!t['Активен']?'disabled':'')+'>Начать</button><button class="secondary" data-do="edit-template" data-id="'+esc(t.Template_ID)+'">Изменить</button><button class="danger" data-do="deactivate-template" data-id="'+esc(t.Template_ID)+'" '+(!t['Активен']?'disabled':'')+'>Деактивировать</button></div></article>').join(''):empty('Шаблонов пока нет.'))+'<button class="link-button" data-do="home">← На главную</button>'; }
    catch(e){showToast(failMessage(e),true);view.innerHTML=empty('Не удалось загрузить шаблоны.');}
  }
  function templateRow(row,index) { return '<div class="exercise-row" data-row="'+index+'"><select data-field="exercise">'+exerciseOptions(row.Exercise_ID)+'</select><input data-field="sets" type="number" min="1" max="30" inputmode="numeric" value="'+esc(row['Подходы']||3)+'" aria-label="Подходы"><div class="inline-actions"><button type="button" class="icon" data-do="move-template-row" data-index="'+index+'" data-dir="-1" aria-label="Выше">↑</button><button type="button" class="icon" data-do="move-template-row" data-index="'+index+'" data-dir="1" aria-label="Ниже">↓</button><button type="button" class="icon" data-do="remove-template-row" data-index="'+index+'" aria-label="Удалить строку">×</button></div></div>'; }
  function syncTemplateRowsFromForm() {
    if(state.screen!=='templateEditor')return;
    state.templateRows=[...view.querySelectorAll('.exercise-row')].map(function(el){return{Exercise_ID:el.querySelector('[data-field="exercise"]').value,'Подходы':el.querySelector('[data-field="sets"]').value||3};});
  }
  async function openTemplateEditor(template) {
    state.screen='templateEditor';state.editingTemplate=template||null;state.templateRows=[];setTitle(template?'Изменить шаблон':'Новый шаблон');
    if(template){try{const links=await api('templateExercises.list',{Template_ID:template.Template_ID,limit:100,offset:0});state.templateRows=(links.records||[]).map(x=>({Exercise_ID:x.Exercise_ID,'Подходы':x['Подходы'],TemplateExercise_ID:x.TemplateExercise_ID}));}catch(e){showToast(failMessage(e),true);return;}}
    state.templateRows.push({Exercise_ID:'','Подходы':3});renderTemplateEditor();
  }
  function renderTemplateEditor() {
    view.innerHTML='<form id="templateForm"><div class="field card"><label for="templateName">Название шаблона</label><input id="templateName" maxlength="200" required value="'+esc(state.editingTemplate?state.editingTemplate.Название:'')+'"></div><section class="card"><div class="section-title"><h2>Упражнения</h2><button type="button" class="link-button" data-do="add-template-row">+ Добавить</button></div><div class="stack">'+state.templateRows.map(templateRow).join('')+'</div><p class="note">Пустая последняя строка не сохраняется. Повтор упражнения разрешён. Меняйте порядок кнопками ↑/↓.</p></section><div class="actions"><button class="primary" type="submit">Сохранить шаблон</button><button class="secondary" type="button" data-do="today-template">Использовать только сегодня</button><button class="link-button" type="button" data-do="go-templates">Отмена</button></div></form>';
  }
  async function saveTemplate(event) {
    event.preventDefault();const name=document.getElementById('templateName').value.trim();
    const rows=[...view.querySelectorAll('.exercise-row')].map(el=>({Exercise_ID:el.querySelector('[data-field="exercise"]').value,'Подходы':Number(el.querySelector('[data-field="sets"]').value)})).filter(x=>x.Exercise_ID);
    if(!name){showToast('Введите название шаблона.',true);return;}if(!rows.length){showToast('Добавьте хотя бы одно упражнение.',true);return;}if(rows.some(x=>!Number.isInteger(x['Подходы'])||x['Подходы']<1)){showToast('Количество подходов должно быть целым числом больше нуля.',true);return;}
    try {
      if(!state.editingTemplate){await api('templates.createWithExercises',{Название:name,Упражнения:rows.map((r,i)=>({Exercise_ID:r.Exercise_ID,Порядок:i+1,Подходы:r['Подходы']}))},true);showToast('Шаблон создан.');}
      else {
        const existing=await api('templateExercises.list',{Template_ID:state.editingTemplate.Template_ID,limit:100,offset:0});
        const old=existing.records||[];
        await api('templates.update',{Template_ID:state.editingTemplate.Template_ID,Название:name},true);
        for(const row of old) await api('templateExercises.remove',{TemplateExercise_ID:row.TemplateExercise_ID},true);
        for(let i=0;i<rows.length;i++) await api('templateExercises.create',{Template_ID:state.editingTemplate.Template_ID,Exercise_ID:rows[i].Exercise_ID,Порядок:i+1,Подходы:rows[i]['Подходы']},true);
        showToast('Шаблон обновлён. Если запрос прервался, проверьте его состав.');
      }
      await renderTemplates();
    } catch(e){showToast(failMessage(e)+' При составном сохранении проверьте шаблон перед повтором.',true);}
  }
  async function startEditorAsOneOff(){
    const name=document.getElementById('templateName').value.trim()||'Тренировка на сегодня';
    const rows=[...view.querySelectorAll('.exercise-row')].map(el=>el.querySelector('[data-field="exercise"]').value).filter(Boolean);
    if(!rows.length){showToast('Выберите хотя бы одно упражнение.',true);return;}if(rows.some(function(id){return !state.exercises.some(function(x){return x.Exercise_ID===id&&x['Активно']===true;});})){showToast('Одно из выбранных упражнений больше недоступно. Обновите справочник.',true);return;}
    try{const workout=await api('workouts.create',{'Дата и время начала':new Date().toISOString(),Название:name,Статус:'В процессе'},true);state.activeWorkout=workout;state.workouts.unshift(workout);for(let i=0;i<rows.length;i++){const exercise=state.exercises.find(x=>x.Exercise_ID===rows[i]);await api('workoutExercises.create',{Workout_ID:workout.Workout_ID,Exercise_ID:exercise.Exercise_ID,'Название на момент тренировки':exercise.Название,Порядок:i+1},true);}showToast('Создана тренировка без постоянного шаблона.');await renderWorkout(workout.Workout_ID);}
    catch(e){showToast(failMessage(e)+' Одноразовая тренировка могла создаться частично; проверьте историю перед повтором.',true);}
  }
  async function renderExercises(query, reload) {
    state.screen='exercises';state.tab='exercises';setTitle('Упражнения');if(reload||!state.exercises.length)loading('Загружаем справочник…');
    try {if(reload||!state.exercises.length){const result=await api('exercises.list',{activeOnly:false,limit:100,offset:0});state.exercises=result.records||[];}const q=(query||'').trim().toLocaleLowerCase('ru');const rows=state.exercises.filter(x=>String(x.Название||'').toLocaleLowerCase('ru').includes(q));view.innerHTML='<div class="field"><input id="exerciseSearch" placeholder="Поиск упражнений" value="'+esc(query||'')+'"></div><div class="section-title" style="margin-top:13px"><h2>Справочник</h2><button class="primary" data-do="new-exercise">Добавить</button></div>'+(rows.length?rows.map(x=>'<article class="card"><div class="section-title"><div><div class="exercise-name">'+esc(x.Название)+'</div><div class="note">'+(x['Активно']?'':'Неактивно · ') +esc(x.Комментарий||'')+'</div></div><button class="secondary" data-do="edit-exercise" data-id="'+esc(x.Exercise_ID)+'">Изменить</button></div><button class="link-button" data-do="exercise-muscles" data-id="'+esc(x.Exercise_ID)+'">Мышечные группы</button></article>').join(''):empty(q?'Ничего не найдено.':'Упражнений пока нет.'));
    }catch(e){showToast(failMessage(e),true);view.innerHTML=empty('Не удалось загрузить справочник.');}
  }
  function exerciseForm(exercise) {
    state.screen='exerciseEditor';state.editingExercise=exercise||null;setTitle(exercise?'Изменить упражнение':'Новое упражнение');
    view.innerHTML='<form id="exerciseForm" class="stack"><div class="field card"><label>Название</label><input id="exerciseName" required maxlength="200" value="'+esc(exercise?exercise.Название:'')+'"></div><div class="field card"><label>Комментарий</label><textarea id="exerciseComment" maxlength="1000">'+esc(exercise?exercise.Комментарий:'')+'</textarea></div><button class="primary" type="submit">Сохранить</button><button class="link-button" type="button" data-do="exercises">Отмена</button></form>'+(exercise&&exercise['Активно']?'<button class="danger" style="width:100%;margin-top:12px" data-do="deactivate-exercise" data-id="'+esc(exercise.Exercise_ID)+'">Деактивировать упражнение</button>':'');
  }
  async function saveExercise(event) {event.preventDefault();const name=document.getElementById('exerciseName').value.trim(),comment=document.getElementById('exerciseComment').value;if(!name)return;try{if(state.editingExercise)await api('exercises.update',{Exercise_ID:state.editingExercise.Exercise_ID,Название:name,Комментарий:comment},true);else await api('exercises.create',{Название:name,Комментарий:comment},true);showToast('Упражнение сохранено.');await renderExercises('');}catch(e){showToast(failMessage(e),true);}}
  async function editMuscles(id) {
    state.screen='exerciseMuscles';state.selectedExercise=state.exercises.find(x=>x.Exercise_ID===id);setTitle('Мышечные группы');loading('Загружаем мышцы…');
    try{const [m,l]=await Promise.all([api('muscles.list',{limit:100,offset:0}),api('exerciseMuscles.list',{Exercise_ID:id,limit:100,offset:0})]);state.muscles=m.records||[];const links=l.records||[];view.innerHTML='<article class="card"><h2>'+esc(state.selectedExercise&&state.selectedExercise.Название)+'</h2><p class="muted">Основная и вспомогательные мышечные группы.</p></article>'+(state.muscles.length?'<form id="muscleForm" class="card stack"><div class="field"><label>Мышечная группа</label><select id="muscleSelect">'+state.muscles.map(m=>'<option value="'+esc(m.Muscle_ID)+'">'+esc(m.Название)+'</option>').join('')+'</select></div><div class="field"><label>Роль</label><select id="muscleRole"><option>Основная</option><option>Вспомогательная</option></select></div><button class="primary">Назначить</button></form>':empty('Справочник мышечных групп пуст. Для его заполнения нужен отдельный ручной безопасный импорт; он не запускается автоматически.'))+(links.length?links.map(r=>'<article class="card row"><span>'+esc(state.muscles.find(m=>m.Muscle_ID===r.Muscle_ID)?.Название||r.Muscle_ID)+' · '+esc(r.Роль)+'</span><button class="danger" data-do="remove-muscle" data-ex="'+esc(id)+'" data-muscle="'+esc(r.Muscle_ID)+'">Убрать</button></article>').join(''):'')+'<button class="link-button" data-do="exercises">← К упражнениям</button>';}
    catch(e){showToast(failMessage(e),true);view.innerHTML=empty('Не удалось загрузить мышечные группы.');}
  }
  async function renderHistory() {state.tab='history';state.screen='history';setTitle('История');loading('Загружаем историю…');try{const r=await api('workouts.list',{limit:50,offset:0});state.workouts=r.records||[];view.innerHTML=state.workouts.length?state.workouts.map(w=>'<article class="card"><div class="section-title"><strong>'+esc(w.Название)+'</strong><span class="pill">'+esc(w.Статус)+'</span></div><div class="muted">'+esc(w['Дата и время начала'])+'</div>'+(w.Статус==='В процессе'?'<button class="primary" data-do="continue-workout" data-id="'+esc(w.Workout_ID)+'">Продолжить</button>':'')+'</article>').join(''):empty('Тренировок пока нет.');}catch(e){showToast(failMessage(e),true);view.innerHTML=empty('Историю загрузить не удалось.');}}
  async function renderWorkout(workoutId) {
    state.screen='workout';setTitle('Тренировка');loading('Открываем тренировку…');
    try {const list=await api('workoutExercises.list',{Workout_ID:workoutId,limit:100,offset:0});state.workoutExercises=list.records||[];state.activeWorkout=state.workouts.find(w=>w.Workout_ID===workoutId)||{Workout_ID:workoutId,Статус:'В процессе'};const setLists=await Promise.all(state.workoutExercises.map(x=>api('sets.list',{WorkoutExercise_ID:x.WorkoutExercise_ID,limit:100,offset:0})));state.sets={};state.workoutExercises.forEach((x,i)=>state.sets[x.WorkoutExercise_ID]=setLists[i].records||[]);drawWorkout();}
    catch(e){showToast(failMessage(e),true);view.innerHTML=empty('Тренировку открыть не удалось.');}
  }
  function drawWorkout() {
    const active=state.activeWorkout&&state.activeWorkout.Статус==='В процессе';
    const items=state.workoutExercises.map(function(x){
      const saved=state.sets[x.WorkoutExercise_ID]||[];
      const savedHtml=saved.map(function(s,i){
        const details=[s['Отдых, сек']!==''&&s['Отдых, сек']!=null?'Отдых '+esc(s['Отдых, сек'])+' сек':'',s.RIR!==''&&s.RIR!=null?'RIR '+esc(s.RIR):'',s.Комментарий?esc(s.Комментарий):''].filter(Boolean).join(' · ');
        return '<div class="set-row saved-set"><span class="set-label">'+(i+1)+'</span><span>'+esc(s.Повторения)+' повт.</span><span>'+esc(s['Вес, кг']===0?0:(s['Вес, кг']||'—'))+' кг</span><span class="note">'+details+'</span></div>';
      }).join('');
      const form=active?'<form class="setForm stack" data-we="'+esc(x.WorkoutExercise_ID)+'"><div class="set-row"><span class="set-label">'+(saved.length+1)+'</span><input name="reps" type="number" min="1" inputmode="numeric" placeholder="Повт." required><input name="weight" type="number" min="0" step="0.1" inputmode="decimal" placeholder="Вес кг"><button class="primary" aria-label="Сохранить подход">+</button></div><details><summary>Отдых, RIR, комментарий</summary><div class="set-extra"><input name="rest" type="number" min="0" inputmode="numeric" placeholder="Отдых, сек"><input name="rir" type="number" min="0" max="10" inputmode="numeric" placeholder="RIR"><input name="comment" maxlength="500" placeholder="Комментарий"></div></details></form>':'';
      return '<section class="card"><h2>'+esc(x['Название на момент тренировки'])+'</h2><div class="previous-result" aria-label="Предыдущий результат"><span>Предыдущий результат</span><span class="note">Пока не загружается</span></div>'+(savedHtml||'<p class="note">Подходы ещё не записаны.</p>')+form+'</section>';
    }).join('');
    view.innerHTML='<div class="workout-head"><strong>'+esc(state.activeWorkout.Название||'Тренировка')+'</strong><div class="inline-actions" style="margin-top:8px">'+(active?'<button class="primary" data-do="finish-workout" data-id="'+esc(state.activeWorkout.Workout_ID)+'">Завершить</button>':'<span class="pill">'+esc(state.activeWorkout.Статус||'')+'</span>')+'<button class="link-button" data-do="home">Главная</button></div></div>'+
      (items||empty('В тренировке пока нет упражнений.'))+
      (active?(state.showAddWorkoutExercise?'<form id="addWorkoutExerciseForm" class="card workout-add"><select name="exercise" required>'+exerciseOptions('')+'</select><button class="primary">Добавить</button><button class="icon" type="button" data-do="cancel-add-exercise">×</button></form>':'<button class="secondary add-exercise-button" data-do="add-workout-exercise">+ Добавить упражнение</button>'):'');
  }
  async function startWorkout(templateId) {
    if(!templateId){state.screen='freeStart';setTitle('Свободная тренировка');view.innerHTML='<form id="freeWorkoutForm" class="stack"><div class="field card"><label>Название тренировки</label><input name="name" value="Свободная тренировка" maxlength="200" required></div><button class="primary">Начать</button><button type="button" class="link-button" data-do="home">Отмена</button></form>';return;}
    try {const r=await api('workouts.startFromTemplate',{Template_ID:templateId,'Дата и время начала':new Date().toISOString()},true);const workout=r.workout;state.workouts.unshift(workout);await renderWorkout(workout.Workout_ID);}
    catch(e){showToast(failMessage(e),true);}
  }
  async function createFreeWorkout(event){event.preventDefault();const name=event.target.name.value.trim();if(!name)return;try{const workout=await api('workouts.create',{'Дата и время начала':new Date().toISOString(),Название:name,Статус:'В процессе'},true);state.workouts.unshift(workout);await renderWorkout(workout.Workout_ID);}catch(e){showToast(failMessage(e),true);}}
  async function addWorkoutExercise(exerciseId) {const exercise=state.exercises.find(e=>e.Exercise_ID===exerciseId&&e['Активно']);if(!exercise)return;try{await api('workoutExercises.create',{Workout_ID:state.activeWorkout.Workout_ID,Exercise_ID:exercise.Exercise_ID,'Название на момент тренировки':exercise.Название,Порядок:state.workoutExercises.length+1},true);state.showAddWorkoutExercise=false;await renderWorkout(state.activeWorkout.Workout_ID);}catch(e){showToast(failMessage(e),true);}}
  async function renderProfile(){state.tab='profile';state.screen='profile';setTitle('Профиль');view.innerHTML='<article class="card"><h2>Staging-профиль</h2><p class="muted">Проверка соединения выполняется через подписанные данные Telegram. Идентификаторы пользователя и таблицы не показываются.</p><span class="pill">Тестовая среда</span></article><button class="secondary" data-do="check-session">Проверить подключение</button><p class="note" style="margin-top:14px">Настройки профиля и избранное пока не поддерживаются API.</p>';}
  async function refresh() {if(state.tab==='home')return refreshHome();if(state.tab==='history')return renderHistory();if(state.tab==='exercises')return renderExercises();return renderProfile();}
  function confirmDeactivate(message) {return window.confirm(message);}
  nav.addEventListener('click',e=>{const b=e.target.closest('[data-tab]');if(!b)return;nav.querySelectorAll('button').forEach(x=>x.classList.toggle('active',x===b));state.tab=b.dataset.tab;refresh();});
  view.addEventListener('input',e=>{if(e.target.id==='exerciseSearch'){const value=e.target.value;renderExercises(value).then(()=>{const input=document.getElementById('exerciseSearch');if(input){input.focus();input.setSelectionRange(value.length,value.length);}});}});
  view.addEventListener('change',e=>{if(e.target.matches('.exercise-row [data-field="exercise"]')){syncTemplateRowsFromForm();const row=Number(e.target.closest('.exercise-row').dataset.row);state.templateRows[row].Exercise_ID=e.target.value;if(e.target.value&&row===state.templateRows.length-1)state.templateRows.push({Exercise_ID:'','Подходы':3});renderTemplateEditor();}});
  view.addEventListener('submit',async e=>{
    if(e.target.id==='templateForm')return saveTemplate(e);
    if(e.target.id==='exerciseForm')return saveExercise(e);
    if(e.target.id==='freeWorkoutForm')return createFreeWorkout(e);
    if(e.target.id==='muscleForm'){e.preventDefault();try{await api('exerciseMuscles.save',{Exercise_ID:state.selectedExercise.Exercise_ID,Muscle_ID:document.getElementById('muscleSelect').value,Роль:document.getElementById('muscleRole').value},true);showToast('Связь сохранена.');await editMuscles(state.selectedExercise.Exercise_ID);}catch(err){showToast(failMessage(err),true);}return;}
    if(e.target.id==='addWorkoutExerciseForm'){e.preventDefault();return addWorkoutExercise(e.target.exercise.value);}
    if(e.target.matches('.setForm')){e.preventDefault();const f=e.target,we=e.target.dataset.we,reps=Number(f.reps.value),p={WorkoutExercise_ID:we,'Номер подхода':(state.sets[we]||[]).length+1,Повторения:reps};if(f.weight.value!=='')p['Вес, кг']=Number(f.weight.value);if(f.rest.value!=='')p['Отдых, сек']=Number(f.rest.value);if(f.rir.value!=='')p.RIR=Number(f.rir.value);if(f.comment.value)p.Комментарий=f.comment.value;try{await api('sets.create',p,true);showToast('Подход сохранён.');await renderWorkout(state.activeWorkout.Workout_ID);}catch(err){showToast(failMessage(err),true);}return;}
  });
  view.addEventListener('click',async e=>{
    const b=e.target.closest('[data-do]');if(!b)return;const id=b.dataset.id;
    try{
      switch(b.dataset.do){
        case 'home':state.tab='home';nav.querySelector('[data-tab="home"]').click();break;
        case 'go-templates':await renderTemplates();break;
        case 'templates':await renderTemplates();break;
        case 'exercises':state.tab='exercises';nav.querySelector('[data-tab="exercises"]').click();break;
        case 'new-template':await openTemplateEditor(null);break;
        case 'edit-template':await openTemplateEditor(state.templates.find(x=>x.Template_ID===id)||{Template_ID:id,Название:''});break;
        case 'add-template-row':syncTemplateRowsFromForm();state.templateRows.splice(Math.max(0,state.templateRows.length-1),0,{Exercise_ID:'','Подходы':3});renderTemplateEditor();break;
        case 'remove-template-row':syncTemplateRowsFromForm();state.templateRows.splice(Number(b.dataset.index),1);if(!state.templateRows.some(x=>!x.Exercise_ID))state.templateRows.push({Exercise_ID:'','Подходы':3});renderTemplateEditor();break;
        case 'move-template-row':{syncTemplateRowsFromForm();const from=Number(b.dataset.index),to=from+Number(b.dataset.dir);if(to>=0&&to<state.templateRows.length){const moved=state.templateRows.splice(from,1)[0];state.templateRows.splice(to,0,moved);renderTemplateEditor();}break;}
        case 'today-template':await startEditorAsOneOff();break;
        case 'start-template':await startWorkout(id);break;
        case 'free-workout':await startWorkout(null);break;
        case 'continue-workout':await renderWorkout(id);break;
        case 'new-exercise':exerciseForm(null);break;
        case 'edit-exercise':exerciseForm(state.exercises.find(x=>x.Exercise_ID===id));break;
        case 'exercise-muscles':await editMuscles(id);break;
        case 'deactivate-exercise':if(confirmDeactivate('Деактивировать упражнение? История тренировок сохранится.')){await api('exercises.deactivate',{Exercise_ID:id},true);showToast('Упражнение деактивировано. История сохранена.');await renderExercises('');}break;
        case 'remove-muscle':if(confirmDeactivate('Убрать эту связь?')){await api('exerciseMuscles.remove',{Exercise_ID:b.dataset.ex,Muscle_ID:b.dataset.muscle},true);await editMuscles(b.dataset.ex);}break;
        case 'deactivate-template':if(confirmDeactivate('Деактивировать шаблон?')){await api('templates.deactivate',{Template_ID:id},true);showToast('Шаблон деактивирован.');await renderTemplates();}break;
        case 'finish-workout':await api('workouts.finish',{Workout_ID:id},true);state.activeWorkout.Статус='Завершена';state.workouts=state.workouts.map(function(w){return w.Workout_ID===id?Object.assign({},w,{Статус:'Завершена'}):w;});showToast('Тренировка завершена.');await renderWorkout(id);break;
        case 'add-workout-exercise':state.showAddWorkoutExercise=true;drawWorkout();break;
        case 'cancel-add-exercise':state.showAddWorkoutExercise=false;drawWorkout();break;
        case 'check-session':{const s=await api('session.check',{});showToast(s.authenticated&&s.tableAvailable?'Staging API доступен.':'Проверка не пройдена.',!s.authenticated||!s.tableAvailable);break;}
      }
    }catch(err){showToast(failMessage(err),true);}
  });
  if(tg&&typeof tg.expand==='function')tg.expand();
  async function init(){
    if(!tg||!tg.initData){connection.textContent='Откройте из Telegram';view.innerHTML=empty('Запустите приложение через staging-бота.');return;}
    if(!cfg||cfg.environment!=='staging'||!/^https:\/\/script\.google\.com\/macros\/s\/[^/]+\/exec$/.test(cfg.apiUrl)||cfg.apiUrl.indexOf('PASTE_')>=0){connection.textContent='Staging не настроен';view.innerHTML=empty('Укажите отдельный staging Web App URL в staging/config.js.');return;}
    client=window.TrainingDiaryApi.createClient({url:cfg.apiUrl,telegramWebApp:tg});
    try{const s=await api('session.check',{});if(!s.authenticated||!s.tableAvailable||s.environment!=='staging')throw{code:'INVALID_SERVER_RESPONSE'};connection.textContent='Staging · подключено';if(tg.ready)tg.ready();await refreshHome();}
    catch(err){connection.textContent='Ошибка подключения';view.innerHTML=empty(esc(failMessage(err)));}
  }
  init();
})();
