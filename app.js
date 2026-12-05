/* ===================================================================
   МультиПлан — вся логика приложения.
   Без сборки: обычный скрипт, Supabase подключён через CDN в index.html.
   Порядок в файле:
     1. Утилиты (даты, тост, ошибки)
     2. События (events + очередь в localStorage)
     3. Подключение и вход
     4. Загрузка данных
     5. Работы
     6. Задачи (добавить / изменить / выполнить / удалить)
     7. Неделя и сводка
     8. Демо-данные
     9. Старт
   =================================================================== */

'use strict';

const CFG = window.APP_CONFIG || {};
const DAY_LIMIT = Number(CFG.DAY_LIMIT_HOURS) || 8;
const QUEUE_KEY = 'multiplan_event_queue';

let sb = null;          // клиент Supabase
let user = null;        // текущий пользователь
let jobs = [];          // все работы пользователя
let tasks = [];         // все задачи пользователя
let weekStart = null;   // понедельник показываемой недели
let editingId = null;   // id задачи, которую редактируем (или null)
let pendingDelete = null; // id задачи/работы, для которой показано подтверждение

const $ = (id) => document.getElementById(id);

/* ============================ 1. Утилиты ============================ */

const WEEKDAYS = ['понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота', 'воскресенье'];
const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];

/** Дата → строка "ГГГГ-ММ-ДД" (без часовых поясов, как хранится в базе). */
function iso(d) {
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

/** "ГГГГ-ММ-ДД" → Date (локальная полночь). */
function fromIso(s) {
  const [y, m, d] = String(s).split('-').map(Number);
  return new Date(y, m - 1, d);
}

function addDays(d, n) {
  const x = new Date(d.getTime());
  x.setDate(x.getDate() + n);
  return x;
}

/** Понедельник недели, в которую попадает дата. */
function mondayOf(d) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const shift = (x.getDay() + 6) % 7; // вс=0 → 6
  return addDays(x, -shift);
}

function humanDate(isoStr) {
  const d = fromIso(isoStr);
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

/** «понедельник» → «Понедельник» (только первое слово, месяц остаётся строчным). */
function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function plural(n, one, few, many) {
  const a = Math.abs(n) % 100, b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  if (b === 1) return one;
  return many;
}

let toastTimer = null;
function toast(message, kind = '') {
  const el = $('toast');
  el.textContent = message;
  el.className = `toast ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3500);
}

/** Показать ошибку поля и записать событие validation_error (форма не очищается). */
function showError(errorElId, message, inputEl, field) {
  $(errorElId).textContent = message;
  if (inputEl) {
    inputEl.setAttribute('aria-invalid', 'true');
    inputEl.focus();
  }
  if (field) logEvent('validation_error', { field, message });
}

function clearErrors(formEl, errorElId) {
  $(errorElId).textContent = '';
  formEl.querySelectorAll('[aria-invalid]').forEach((el) => el.removeAttribute('aria-invalid'));
}

/* ====================== 2. События (аналитика) ====================== */

function readQueue() {
  try { return JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]'); }
  catch { return []; }
}

function writeQueue(list) {
  try { localStorage.setItem(QUEUE_KEY, JSON.stringify(list.slice(-200))); }
  catch { /* localStorage может быть недоступен — не ломаем приложение */ }
}

/**
 * Записать событие. Если отправка не удалась (нет сети, сбой) —
 * событие кладётся в очередь в localStorage и досылается позже.
 */
async function logEvent(name, props = {}, isDemo = false) {
  const row = { name, props, is_demo: isDemo };
  if (!sb || !user || !navigator.onLine) {
    writeQueue(readQueue().concat([row]));
    return;
  }
  try {
    const { error } = await sb.from('events').insert({ ...row, user_id: user.id });
    if (error) throw error;
  } catch {
    writeQueue(readQueue().concat([row]));
  }
}

/** Дослать всё, что лежит в очереди. */
async function flushQueue() {
  const queue = readQueue();
  if (!queue.length || !sb || !user || !navigator.onLine) return;
  writeQueue([]); // забираем партию; при неудаче вернём обратно
  try {
    const { error } = await sb.from('events')
      .insert(queue.map((e) => ({ ...e, user_id: user.id })));
    if (error) throw error;
  } catch {
    writeQueue(queue.concat(readQueue()));
  }
}

/* ===================== 3. Подключение и вход ===================== */

function configOk() {
  return CFG.SUPABASE_URL && CFG.SUPABASE_ANON_KEY
    && !String(CFG.SUPABASE_URL).includes('PASTE')
    && !String(CFG.SUPABASE_ANON_KEY).includes('PASTE');
}

/** Понятный текст вместо технической ошибки Supabase. */
function authErrorText(error) {
  const m = String(error && error.message || '').toLowerCase();
  if (!navigator.onLine || m.includes('failed to fetch') || m.includes('network'))
    return 'Нет интернета. Проверьте связь и попробуйте снова.';
  if (m.includes('invalid login')) return 'Неверная почта или пароль.';
  if (m.includes('already registered') || m.includes('already been registered'))
    return 'Такая почта уже зарегистрирована — нажмите «Войти».';
  if (m.includes('password')) return 'Пароль слишком короткий: нужно минимум 6 символов.';
  if (m.includes('email')) return 'Проверьте адрес почты.';
  return 'Не удалось выполнить вход. Попробуйте ещё раз.';
}

function validAuthInput() {
  const email = $('authEmail').value.trim();
  const pass = $('authPassword').value;
  if (!email || !email.includes('@') || !email.includes('.')) {
    showError('authError', 'Введите адрес почты, например you@example.com.', $('authEmail'), 'auth_email');
    return null;
  }
  if (pass.length < 6) {
    showError('authError', 'Пароль должен быть не короче 6 символов.', $('authPassword'), 'auth_password');
    return null;
  }
  return { email, password: pass };
}

async function doAuth(mode) {
  clearErrors($('authForm'), 'authError');
  const creds = validAuthInput();
  if (!creds) return;

  const buttons = [$('loginBtn'), $('signupBtn')];
  buttons.forEach((b) => { b.disabled = true; });
  const loginLabel = $('loginBtn').textContent;
  const signupLabel = $('signupBtn').textContent;
  (mode === 'login' ? $('loginBtn') : $('signupBtn')).textContent = 'Подождите…';

  try {
    const { data, error } = mode === 'login'
      ? await sb.auth.signInWithPassword(creds)
      : await sb.auth.signUp(creds);
    if (error) throw error;
    if (!data.session) {
      // подтверждение почты включено в проекте Supabase
      showError('authError', 'Аккаунт создан. Подтвердите почту по письму и нажмите «Войти».');
      return;
    }
    // onAuthStateChange поднимет приложение
  } catch (error) {
    showError('authError', authErrorText(error));
  } finally {
    buttons.forEach((b) => { b.disabled = false; });
    $('loginBtn').textContent = loginLabel;
    $('signupBtn').textContent = signupLabel;
  }
}

async function onSignedIn(session) {
  user = session.user;
  $('userEmail').textContent = user.email || '';
  $('logoutBtn').classList.remove('hidden');
  $('authView').classList.add('hidden');
  $('appView').classList.remove('hidden');
  weekStart = mondayOf(new Date());
  await logEvent('session_start');
  await flushQueue();
  await loadAll();
}

function onSignedOut() {
  user = null;
  jobs = [];
  tasks = [];
  $('userEmail').textContent = '';
  $('logoutBtn').classList.add('hidden');
  $('appView').classList.add('hidden');
  $('authView').classList.remove('hidden');
  $('authPassword').value = '';
}

/* ========================= 4. Загрузка данных ========================= */

async function loadAll() {
  try {
    const [jobsRes, tasksRes] = await Promise.all([
      sb.from('jobs').select('*').order('created_at', { ascending: true }),
      sb.from('tasks').select('*').order('created_at', { ascending: true }),
    ]);
    if (jobsRes.error) throw jobsRes.error;
    if (tasksRes.error) throw tasksRes.error;
    jobs = jobsRes.data || [];
    tasks = tasksRes.data || [];
    render();
  } catch (error) {
    toast(navigator.onLine
      ? 'Не удалось загрузить данные. Обновите страницу.'
      : 'Нет интернета — данные не загрузились.', 'err');
    console.error(error);
  }
}

function jobById(id) { return jobs.find((j) => j.id === id) || null; }

/* ============================ 5. Работы ============================ */

function renderJobs() {
  const list = $('jobsList');
  const select = $('taskJob');

  if (!jobs.length) {
    list.innerHTML = '<li class="muted small">Работ пока нет. Добавьте первую — например «Основная» или «Клиент А».</li>';
  } else {
    list.innerHTML = jobs.map((j) => {
      const count = tasks.filter((t) => t.job_id === j.id).length;
      const confirming = pendingDelete === `job:${j.id}`;
      return `<li>
        <span class="dot" style="background:${esc(j.color)}"></span>
        <span class="name">${esc(j.name)}${j.is_demo ? ' <span class="tag demo">демо</span>' : ''}</span>
        <span class="muted small">${count} ${plural(count, 'задача', 'задачи', 'задач')}</span>
        <button class="btn small ghost danger" data-del-job="${j.id}" title="Удалить работу">✕</button>
      </li>
      ${confirming ? `<li class="confirm">
        Удалить работу «${esc(j.name)}»? Вместе с ней удалятся её задачи (${count}).
        <div class="row">
          <button class="btn small danger" data-del-job-yes="${j.id}">Да, удалить</button>
          <button class="btn small ghost" data-cancel-del="1">Отмена</button>
        </div></li>` : ''}`;
    }).join('');
  }

  const keep = select.value;
  select.innerHTML = jobs.length
    ? jobs.map((j) => `<option value="${j.id}">${esc(j.name)}${j.is_demo ? ' (демо)' : ''}</option>`).join('')
    : '<option value="">— сначала добавьте работу —</option>';
  if (keep && jobs.some((j) => j.id === keep)) select.value = keep;
}

async function addJob(event) {
  event.preventDefault();
  clearErrors($('jobForm'), 'jobError');

  const name = $('jobName').value.trim();
  if (!name) {
    showError('jobError', 'Введите название работы.', $('jobName'), 'job_name');
    return;
  }
  if (jobs.some((j) => j.name.toLowerCase() === name.toLowerCase())) {
    showError('jobError', 'Работа с таким названием уже есть.', $('jobName'), 'job_duplicate');
    return;
  }
  if (!navigator.onLine) {
    showError('jobError', 'Нет интернета — работа не сохранится. Попробуйте позже.', null, 'offline');
    return;
  }

  const btn = $('jobSubmit');
  btn.disabled = true;                        // защита от двойного нажатия
  const label = btn.textContent;
  btn.textContent = '…';
  try {
    const { data, error } = await sb.from('jobs')
      .insert({ name, color: $('jobColor').value, user_id: user.id })
      .select().single();
    if (error) throw error;
    jobs.push(data);
    $('jobName').value = '';                  // очищаем только после успеха
    await logEvent('job_created', { job_id: data.id });
    toast('Работа добавлена', 'ok');
    render();
  } catch (error) {
    showError('jobError', 'Не удалось сохранить работу. Проверьте связь и попробуйте снова.');
    await logEvent('save_failed', { what: 'job', message: String(error.message || error) });
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

async function deleteJob(id) {
  const job = jobById(id);
  try {
    const { error } = await sb.from('jobs').delete().eq('id', id);
    if (error) throw error;
    jobs = jobs.filter((j) => j.id !== id);
    tasks = tasks.filter((t) => t.job_id !== id);
    pendingDelete = null;
    await logEvent('job_deleted', { job_id: id }, !!(job && job.is_demo));
    toast('Работа удалена', 'ok');
    render();
  } catch (error) {
    toast('Не удалось удалить работу.', 'err');
    await logEvent('save_failed', { what: 'job_delete', message: String(error.message || error) });
  }
}

/* ============================ 6. Задачи ============================ */

function readTaskForm() {
  return {
    title: $('taskTitle').value.trim(),
    job_id: $('taskJob').value,
    deadline: $('taskDeadline').value,
    plan_date: $('taskPlan').value,
    hours: $('taskHours').value,
  };
}

/** Проверки ввода задачи. Возвращает готовую строку или null (ошибка показана). */
function validateTask(form) {
  const title = String(form.title || '').trim();   // обрезаем здесь тоже: один пробел — это пустое название
  if (!jobs.length) {
    showError('taskError', 'Сначала добавьте хотя бы одну работу — задача должна быть к чему-то привязана.',
      $('jobName'), 'no_jobs');
    return null;
  }
  if (!title) {
    showError('taskError', 'Напишите, что нужно сделать.', $('taskTitle'), 'task_title');
    return null;
  }
  if (!form.job_id) {
    showError('taskError', 'Выберите, от какой работы эта задача.', $('taskJob'), 'task_job');
    return null;
  }
  if (!form.deadline) {
    showError('taskError', 'Укажите срок сдачи.', $('taskDeadline'), 'task_deadline');
    return null;
  }
  if (!form.plan_date) {
    showError('taskError', 'Укажите день, когда будете это делать.', $('taskPlan'), 'task_plan');
    return null;
  }
  if (form.plan_date > form.deadline) {
    showError('taskError',
      `День работы (${humanDate(form.plan_date)}) позже срока сдачи (${humanDate(form.deadline)}). Выберите день не позже срока.`,
      $('taskPlan'), 'plan_after_deadline');
    return null;
  }
  const hours = Number(String(form.hours).replace(',', '.'));
  if (!form.hours || !Number.isFinite(hours) || hours <= 0) {
    showError('taskError', 'Часы должны быть больше 0 — например 1 или 2,5.', $('taskHours'), 'hours_too_small');
    return null;
  }
  if (hours > 24) {
    showError('taskError', 'В сутках 24 часа — укажите значение не больше 24.', $('taskHours'), 'hours_too_big');
    return null;
  }
  return {
    title,
    job_id: form.job_id,
    deadline: form.deadline,
    plan_date: form.plan_date,
    hours: Math.round(hours * 10) / 10,
  };
}

function resetTaskForm() {
  editingId = null;
  $('taskForm').reset();
  $('taskFormTitle').textContent = 'Новая задача';
  $('taskSubmit').textContent = 'Добавить задачу';
  $('taskCancel').classList.add('hidden');
  clearErrors($('taskForm'), 'taskError');
  prefillDates();
  renderJobs();
}

function prefillDates() {
  const today = iso(new Date());
  if (!$('taskPlan').value) $('taskPlan').value = today;
  if (!$('taskDeadline').value) $('taskDeadline').value = today;
}

async function submitTask(event) {
  event.preventDefault();
  clearErrors($('taskForm'), 'taskError');

  const row = validateTask(readTaskForm());
  if (!row) return;                              // форма НЕ очищается

  if (!navigator.onLine) {
    showError('taskError', 'Нет интернета — задача не сохранится. Текст сохранён в форме, попробуйте позже.',
      null, 'offline');
    return;
  }

  const btn = $('taskSubmit');
  if (btn.disabled) return;                      // второй клик по заблокированной кнопке
  btn.disabled = true;                           // защита от двойного нажатия №1
  const label = btn.textContent;
  btn.textContent = 'Сохраняем…';

  try {
    if (editingId) {
      const { data, error } = await sb.from('tasks').update(row).eq('id', editingId).select().single();
      if (error) throw error;
      tasks = tasks.map((t) => (t.id === data.id ? data : t));
      await logEvent('task_updated', { task_id: data.id }, !!data.is_demo);
      toast('Задача обновлена', 'ok');
    } else {
      // защита от двойного нажатия №2: уникальный client_request_id —
      // если запрос всё же уйдёт дважды, база отклонит дубль.
      const requestId = (crypto.randomUUID && crypto.randomUUID())
        || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
      const { data, error } = await sb.from('tasks')
        .insert({ ...row, user_id: user.id, client_request_id: requestId })
        .select().single();
      if (error) {
        if (error.code === '23505' || String(error.message).includes('client_request_id')) {
          toast('Задача уже сохранена', 'ok');          // дубль отклонён базой
          await loadAll();
          return;
        }
        throw error;
      }
      tasks.push(data);
      await logEvent('task_created', { task_id: data.id, hours: row.hours });
      toast('Задача сохранена', 'ok');
    }
    resetTaskForm();
    weekStart = mondayOf(fromIso(row.plan_date));   // показываем неделю, куда попала задача
    render();
  } catch (error) {
    showError('taskError', 'Не удалось сохранить. Данные остались в форме — попробуйте ещё раз.');
    await logEvent('save_failed', { what: editingId ? 'task_update' : 'task_create',
      message: String(error.message || error) });
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

function startEdit(id) {
  const task = tasks.find((t) => t.id === id);
  if (!task) return;
  editingId = id;
  pendingDelete = null;
  $('taskTitle').value = task.title;
  $('taskJob').value = task.job_id;
  $('taskDeadline').value = task.deadline;
  $('taskPlan').value = task.plan_date;
  $('taskHours').value = task.hours;
  $('taskFormTitle').textContent = 'Изменить задачу';
  $('taskSubmit').textContent = 'Сохранить изменения';
  $('taskCancel').classList.remove('hidden');
  clearErrors($('taskForm'), 'taskError');
  $('taskCard').scrollIntoView({ behavior: 'smooth', block: 'center' });
  render();
}

async function toggleDone(id) {
  const task = tasks.find((t) => t.id === id);
  if (!task) return;
  const next = !task.done;
  try {
    const { data, error } = await sb.from('tasks').update({ done: next }).eq('id', id).select().single();
    if (error) throw error;
    tasks = tasks.map((t) => (t.id === id ? data : t));
    await logEvent(next ? 'task_done' : 'task_updated', { task_id: id, done: next }, !!task.is_demo);
    render();
  } catch (error) {
    toast('Не удалось отметить задачу. Проверьте связь.', 'err');
    await logEvent('save_failed', { what: 'task_done', message: String(error.message || error) });
  }
}

async function deleteTask(id) {
  const task = tasks.find((t) => t.id === id);
  try {
    const { error } = await sb.from('tasks').delete().eq('id', id);
    if (error) throw error;
    tasks = tasks.filter((t) => t.id !== id);
    pendingDelete = null;
    if (editingId === id) resetTaskForm();
    await logEvent('task_deleted', { task_id: id }, !!(task && task.is_demo));
    toast('Задача удалена', 'ok');
    render();
  } catch (error) {
    toast('Не удалось удалить задачу. Проверьте связь.', 'err');
    await logEvent('save_failed', { what: 'task_delete', message: String(error.message || error) });
  }
}

/* ======================= 7. Неделя и сводка ======================= */

/** Часы к работе в этот день (учитываем только невыполненные — как в метриках). */
function loadOfDay(dayIso) {
  return tasks
    .filter((t) => t.plan_date === dayIso && !t.done)
    .reduce((sum, t) => sum + Number(t.hours), 0);
}

/** Разные работы, у которых дедлайн в этот день (конфликт — если их ≥2). */
function deadlineJobsOfDay(dayIso) {
  const ids = new Set(tasks.filter((t) => t.deadline === dayIso && !t.done).map((t) => t.job_id));
  return [...ids];
}

function fmtHours(h) {
  const n = Math.round(h * 10) / 10;
  return `${String(n).replace('.', ',')} ч`;
}

function renderWeek() {
  const todayIso = iso(new Date());
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));

  $('weekTitle').textContent =
    `Неделя ${humanDate(iso(days[0]))} — ${humanDate(iso(days[6]))} ${days[6].getFullYear()}`;

  $('week').innerHTML = days.map((d, i) => {
    const dayIso = iso(d);
    const hours = loadOfDay(dayIso);
    const doneHours = tasks.filter((t) => t.plan_date === dayIso && t.done)
      .reduce((s, t) => s + Number(t.hours), 0);
    const overload = hours > DAY_LIMIT;
    const deadlineJobs = deadlineJobsOfDay(dayIso);
    const conflict = deadlineJobs.length >= 2;

    const dayTasks = tasks
      .filter((t) => t.plan_date === dayIso)
      .sort((a, b) => Number(a.done) - Number(b.done) || a.deadline.localeCompare(b.deadline));

    const tags = [
      overload ? `<span class="tag overload" title="Больше ${DAY_LIMIT} часов работы в один день">перегруз</span>` : '',
      conflict ? `<span class="tag conflict" title="Дедлайны от ${deadlineJobs.length} разных работ в один день">конфликт дедлайнов</span>` : '',
    ].join('');

    const items = dayTasks.map((t) => {
      const job = jobById(t.job_id);
      const isDeadlineToday = t.deadline === dayIso;
      const confirming = pendingDelete === `task:${t.id}`;
      return `<li class="task ${t.done ? 'done' : ''} ${editingId === t.id ? 'editing' : ''}"
                  style="border-left-color:${esc(job ? job.color : '#9aa3b2')}">
        <div class="task-title">${esc(t.title)}</div>
        <div class="task-job">${esc(job ? job.name : 'работа удалена')}</div>
        <div class="task-meta">
          ${fmtHours(t.hours)} · срок ${humanDate(t.deadline)}
          ${isDeadlineToday ? '<span class="tag deadline">сдать сегодня</span>' : ''}
          ${t.is_demo ? '<span class="tag demo">демо</span>' : ''}
        </div>
        <div class="task-actions">
          <button class="btn small" data-done="${t.id}">${t.done ? 'Вернуть' : 'Выполнено'}</button>
          <button class="btn small ghost" data-edit="${t.id}">Изменить</button>
          <button class="btn small ghost danger" data-del="${t.id}">Удалить</button>
        </div>
        ${confirming ? `<div class="confirm">Удалить задачу «${esc(t.title)}»?
          <div class="row">
            <button class="btn small danger" data-del-yes="${t.id}">Да, удалить</button>
            <button class="btn small ghost" data-cancel-del="1">Отмена</button>
          </div></div>` : ''}
      </li>`;
    }).join('');

    return `<article class="day ${dayIso === todayIso ? 'today' : ''} ${overload ? 'overload' : ''}">
      <div class="day-head">
        <span class="day-name">${cap(WEEKDAYS[i])}, ${d.getDate()} ${MONTHS[d.getMonth()]}</span>
        <span class="day-hours">${hours ? fmtHours(hours) : 'свободно'}${doneHours ? ` · сделано ${fmtHours(doneHours)}` : ''}</span>
      </div>
      ${tags ? `<div class="tags">${tags}</div>` : ''}
      <ul class="tasks">${items || '<li class="empty-day">Задач нет</li>'}</ul>
    </article>`;
  }).join('');
}

function renderSummary() {
  const days = Array.from({ length: 7 }, (_, i) => iso(addDays(weekStart, i)));
  const weekTasks = tasks.filter((t) => days.includes(t.plan_date));
  const hours = weekTasks.filter((t) => !t.done).reduce((s, t) => s + Number(t.hours), 0);
  const overloaded = days.filter((d) => loadOfDay(d) > DAY_LIMIT).length;
  const conflicts = days.filter((d) => deadlineJobsOfDay(d).length >= 2).length;
  const doneCount = weekTasks.filter((t) => t.done).length;

  $('summary').innerHTML = `
    <div class="stat"><span class="muted small">Часов работы на неделе</span><b>${fmtHours(hours)}</b></div>
    <div class="stat ${overloaded ? 'alert' : ''}"><span class="muted small">Перегруженных дней (> ${DAY_LIMIT} ч)</span><b>${overloaded}</b></div>
    <div class="stat ${conflicts ? 'alert' : ''}"><span class="muted small">Конфликтов дедлайнов</span><b>${conflicts}</b></div>
    <div class="stat"><span class="muted small">Выполнено задач</span><b>${doneCount} из ${weekTasks.length}</b></div>`;
}

function render() {
  renderJobs();
  renderSummary();
  renderWeek();
}

/* ========================== 8. Демо-данные ========================== */

/**
 * Создаёт 3 работы и 8 задач с пометкой is_demo = true.
 * Специально закладываем один перегруженный день (> 8 ч)
 * и один день с дедлайнами от двух разных работ.
 */
async function seedDemo() {
  const btn = $('seedDemo');
  if (btn.disabled) return;
  if (!navigator.onLine) { toast('Нет интернета — демо не создать.', 'err'); return; }
  btn.disabled = true;
  const label = btn.textContent;
  btn.textContent = 'Создаём…';

  const mon = mondayOf(new Date());
  const D = (n) => iso(addDays(mon, n));

  try {
    const { data: newJobs, error: jobsError } = await sb.from('jobs').insert([
      { name: 'Демо: Студия', color: '#4f7cff', is_demo: true, user_id: user.id },
      { name: 'Демо: Клиент А', color: '#e2663c', is_demo: true, user_id: user.id },
      { name: 'Демо: Подработка', color: '#18a06a', is_demo: true, user_id: user.id },
    ]).select();
    if (jobsError) throw jobsError;

    const [studio, client, extra] = newJobs;
    const demoTasks = [
      // среда (D(2)) — перегруз: 4 + 3 + 2,5 = 9,5 ч
      { job_id: studio.id, title: 'Демо: смонтировать ролик', plan_date: D(2), deadline: D(3), hours: 4 },
      { job_id: client.id, title: 'Демо: отчёт по рекламе', plan_date: D(2), deadline: D(4), hours: 3 },
      { job_id: extra.id, title: 'Демо: расшифровать интервью', plan_date: D(2), deadline: D(5), hours: 2.5 },
      // четверг (D(3)) — конфликт: дедлайны у «Студии» и «Клиента А»
      { job_id: studio.id, title: 'Демо: сдать правки по ролику', plan_date: D(3), deadline: D(3), hours: 2 },
      { job_id: client.id, title: 'Демо: презентация для клиента', plan_date: D(1), deadline: D(3), hours: 3 },
      // обычная нагрузка
      { job_id: studio.id, title: 'Демо: созвон с командой', plan_date: D(0), deadline: D(0), hours: 1 },
      { job_id: extra.id, title: 'Демо: разобрать заявки', plan_date: D(4), deadline: D(6), hours: 2 },
      // дедлайн у «Клиента А» намеренно в D(4), где у него уже есть дедлайн, а не в D(6):
      // иначе в D(6) сошлись бы дедлайны «Подработки» и «Клиента А» и конфликтов стало бы два, а нужен один.
      { job_id: client.id, title: 'Демо: согласовать бюджет', plan_date: D(4), deadline: D(4), hours: 1.5 },
    ].map((t) => ({
      ...t, is_demo: true, user_id: user.id,
      client_request_id: (crypto.randomUUID && crypto.randomUUID()) || `${Date.now()}-${Math.random()}`,
    }));

    const { error: tasksError } = await sb.from('tasks').insert(demoTasks);
    if (tasksError) throw tasksError;

    await logEvent('demo_seeded', { jobs: 3, tasks: demoTasks.length }, true);
    toast('Демо-данные созданы: 3 работы и 8 задач', 'ok');
    await loadAll();
  } catch (error) {
    toast('Не удалось создать демо-данные.', 'err');
    await logEvent('save_failed', { what: 'demo_seed', message: String(error.message || error) }, true);
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

async function clearDemo() {
  const btn = $('clearDemo');
  if (btn.disabled) return;
  btn.disabled = true;
  try {
    const t = await sb.from('tasks').delete().eq('is_demo', true);
    if (t.error) throw t.error;
    const j = await sb.from('jobs').delete().eq('is_demo', true);
    if (j.error) throw j.error;
    await logEvent('demo_cleared', {}, true);
    toast('Демо-данные удалены', 'ok');
    await loadAll();
  } catch (error) {
    toast('Не удалось удалить демо-данные.', 'err');
    await logEvent('save_failed', { what: 'demo_clear', message: String(error.message || error) }, true);
  } finally {
    btn.disabled = false;
  }
}

/* ============================= 9. Старт ============================= */

function bindEvents() {
  $('authForm').addEventListener('submit', (e) => { e.preventDefault(); doAuth('login'); });
  $('signupBtn').addEventListener('click', () => doAuth('signup'));
  $('logoutBtn').addEventListener('click', async () => { await sb.auth.signOut(); });

  $('jobForm').addEventListener('submit', addJob);
  $('taskForm').addEventListener('submit', submitTask);
  $('taskCancel').addEventListener('click', resetTaskForm);

  $('seedDemo').addEventListener('click', seedDemo);
  $('clearDemo').addEventListener('click', clearDemo);

  $('prevWeek').addEventListener('click', () => { weekStart = addDays(weekStart, -7); render(); });
  $('nextWeek').addEventListener('click', () => { weekStart = addDays(weekStart, 7); render(); });
  $('todayWeek').addEventListener('click', () => { weekStart = mondayOf(new Date()); render(); });

  // Один обработчик на всё приложение — кнопки внутри дней создаются заново при каждом render()
  $('appView').addEventListener('click', (event) => {
    const el = event.target.closest('button');
    if (!el) return;
    const d = el.dataset;
    if (d.done) toggleDone(d.done);
    else if (d.edit) startEdit(d.edit);
    else if (d.del) { pendingDelete = `task:${d.del}`; render(); }
    else if (d.delYes) deleteTask(d.delYes);
    else if (d.delJob) { pendingDelete = `job:${d.delJob}`; render(); }
    else if (d.delJobYes) deleteJob(d.delJobYes);
    else if (d.cancelDel) { pendingDelete = null; render(); }
  });

  // Нет интернета
  const updateOnline = () => {
    $('offlineBanner').classList.toggle('hidden', navigator.onLine);
    if (navigator.onLine) flushQueue();
  };
  window.addEventListener('online', updateOnline);
  window.addEventListener('offline', updateOnline);
  updateOnline();
}

async function start() {
  $('appName').textContent = CFG.APP_NAME || 'МультиПлан';
  document.title = `${CFG.APP_NAME || 'МультиПлан'} — задачи с нескольких работ в одном месте`;

  if (!configOk()) {
    $('configWarning').classList.remove('hidden');
    $('authView').classList.remove('hidden');
    $('authForm').querySelectorAll('input, button').forEach((el) => { el.disabled = true; });
    return;
  }

  sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY);
  bindEvents();
  prefillDates();

  sb.auth.onAuthStateChange((event, session) => {
    if (session && session.user) {
      if (!user) onSignedIn(session);
    } else if (event === 'SIGNED_OUT') {
      onSignedOut();
    }
  });

  const { data } = await sb.auth.getSession();
  if (data.session) await onSignedIn(data.session);
  else onSignedOut();
}

document.addEventListener('DOMContentLoaded', start);
