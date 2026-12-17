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
const HOURS_KEY = 'multiplan_job_hours';   // сколько часов обычно ставят задачам каждой работы

let sb = null;          // клиент Supabase
let user = null;        // текущий пользователь
let jobs = [];          // все работы пользователя
let tasks = [];         // все задачи пользователя
let weekStart = null;   // понедельник показываемой недели
let editingId = null;   // id задачи, которую редактируем (или null)
let pendingDelete = null; // id задачи/работы, для которой показано подтверждение
const busy = new Set();   // id задач/работ, по которым уже идёт запрос (второй клик игнорируем)
let pendingRequest = null; // { key, id } — client_request_id для текущего содержимого формы
let autoHours = null;     // часы, подставленные автоматически (пока человек их не трогал)
let entrySource = 'form'; // откуда начали задачу: 'form' или 'day_plus' (кнопка «+» в дне)
let quickPicks = 0;       // сколько раз в этой задаче нажали быстрые кнопки дат и часов
let editingJobId = null;  // работа, открытая в карточке (название, цвет, оплата, заметки)
let jobFilter = null;     // работа, по которой отфильтрована неделя (null — все работы)
let movePickId = null;    // задача, у которой открыт выбор дня «Перенести на…»
let dragId = null;        // задача, которую сейчас тащат мышью

const $ = (id) => document.getElementById(id);

/* ============================ 1. Утилиты ============================ */

const WEEKDAYS = ['понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота', 'воскресенье'];
const MONTHS_IN = ['январе', 'феврале', 'марте', 'апреле', 'мае', 'июне',
  'июле', 'августе', 'сентябре', 'октябре', 'ноябре', 'декабре'];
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

const WEEKDAYS_SHORT = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];
const MONTHS_SHORT = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн',
  'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];

/** "2026-12-08" → "вт, 8 дек" — коротко, для узких колонок недели. */
function shortDate(isoStr) {
  const d = fromIso(isoStr);
  return `${WEEKDAYS_SHORT[(d.getDay() + 6) % 7]}, ${d.getDate()} ${MONTHS_SHORT[d.getMonth()]}`;
}

/** Сколько дней от a до b. Округляем: при переводе часов в сутках бывает 23 или 25 часов. */
function daysBetween(a, b) {
  return Math.round((fromIso(b) - fromIso(a)) / 86400000);
}

const maxIso = (a, b) => (a > b ? a : b);
const minIso = (a, b) => (a < b ? a : b);

/**
 * Новый client_request_id. crypto.randomUUID есть не везде (например, iOS до 15.4),
 * а колонка в базе типа uuid — поэтому запасной вариант тоже настоящий UUID v4,
 * а не «время-случайное число» (такое база отклонила бы, и задача не сохранилась бы).
 */
function newRequestId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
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
let toastAction = null;   // { label, run } — кнопка в тосте, например «Отменить»

/** Всплывающее сообщение внизу. С action — с кнопкой и дольше (6 с), чтобы успеть нажать. */
function toast(message, kind = '', action = null) {
  const el = $('toast');
  toastAction = action;
  el.innerHTML = esc(message)
    + (action ? ` <button type="button" class="toast-btn" data-toast-action="1">${esc(action.label)}</button>` : '');
  el.className = `toast ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.classList.add('hidden'); toastAction = null; }, action ? 6000 : 3500);
}

function runToastAction() {
  const action = toastAction;
  toastAction = null;
  $('toast').classList.add('hidden');
  if (action) return action.run();
  return undefined;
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
 * Записать событие. Интерфейс его НЕ ждёт: аналитика не должна тормозить кнопки.
 * Если отправка не удалась (нет сети, сбой) — событие кладётся в очередь в localStorage
 * вместе с моментом, когда оно случилось, и досылается позже.
 */
async function logEvent(name, props = {}, isDemo = false) {
  const row = { name, props, is_demo: isDemo };
  const queueIt = () => writeQueue(readQueue().concat([{
    ...row, user_id: user ? user.id : null, created_at: new Date().toISOString(),
  }]));
  if (!sb || !user || !navigator.onLine) { queueIt(); return; }
  try {
    const { error } = await sb.from('events').insert({ ...row, user_id: user.id });
    if (error) throw error;
  } catch {
    queueIt();
  }
}

/**
 * Дослать очередь. Событие уходит только от имени того аккаунта, при котором случилось:
 * если на этом устройстве вышли и вошли под другим, чужие события ждут своего владельца.
 * (Раньше они подписывались текущим аккаунтом — и статистика одного человека
 * приписывалась другому.)
 */
async function flushQueue() {
  if (!sb || !user || !navigator.onLine) return;
  const queue = readQueue();
  const mine = queue.filter((e) => !e.user_id || e.user_id === user.id);
  if (!mine.length) return;
  writeQueue(queue.filter((e) => !mine.includes(e)));   // забираем партию; при неудаче вернём
  try {
    const { error } = await sb.from('events').insert(mine.map((e) => ({
      name: e.name,
      props: e.props || {},
      is_demo: !!e.is_demo,
      user_id: user.id,
      created_at: e.created_at || new Date().toISOString(),   // когда событие случилось, а не когда дошло
    })));
    if (error) throw error;
  } catch {
    writeQueue(mine.concat(readQueue()));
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
  if (m.includes('rate limit') || m.includes('too many'))
    return 'Слишком много попыток подряд. Подождите минуту и попробуйте снова.';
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
  // Supabase сообщает о готовой сессии дважды: событием INITIAL_SESSION и ответом getSession().
  // Без этой проверки при каждом открытии писалось два session_start, а данные грузились дважды.
  if (user && user.id === session.user.id) return;
  user = session.user;
  $('userEmail').textContent = user.email || '';
  $('logoutBtn').classList.remove('hidden');
  $('authView').classList.add('hidden');
  $('appView').classList.remove('hidden');
  weekStart = mondayOf(new Date());
  logEvent('session_start');
  flushQueue();
  await loadAll();
}

function onSignedOut() {
  user = null;
  jobs = [];
  tasks = [];
  editingId = null;
  pendingDelete = null;
  pendingRequest = null;
  editingJobId = null;
  jobFilter = null;
  movePickId = null;
  $('taskForm').reset();         // следующий, кто войдёт на этом устройстве, не увидит чужой черновик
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
    // задачу, которую редактировали, могли удалить (например, вместе с демо) — выходим из правки
    if (editingId && !tasks.some((t) => t.id === editingId)) resetTaskForm();
    else render();
  } catch (error) {
    toast(navigator.onLine
      ? 'Не удалось загрузить данные. Обновите страницу.'
      : 'Нет интернета — данные не загрузились.', 'err');
    console.error(error);
  }
}

function jobById(id) { return jobs.find((j) => j.id === id) || null; }
function jobName(job) { return job ? job.name : 'работа удалена'; }
function jobColor(job) { return job ? job.color : '#9aa3b2'; }

function weekIsoDays() {
  return weekStart ? Array.from({ length: 7 }, (_, i) => iso(addDays(weekStart, i))) : [];
}

/** Часы невыполненных задач работы на показанной неделе — «сколько я отдаю этой работе». */
function weekHoursOfJob(jobId) {
  const days = weekIsoDays();
  return tasks.filter((t) => t.job_id === jobId && !t.done && days.includes(t.plan_date))
    .reduce((s, t) => s + Number(t.hours), 0);
}

/** Все часы задач работы (и сделанных, и запланированных) в календарном месяце даты now. */
function monthHoursOfJob(jobId, now = new Date()) {
  const month = iso(now).slice(0, 7);           // "2026-12"
  return tasks.filter((t) => t.job_id === jobId && String(t.plan_date).slice(0, 7) === month)
    .reduce((s, t) => s + Number(t.hours), 0);
}

function fmtMoney(n) {
  return `${Math.round(n).toLocaleString('ru-RU')}\u00a0₽`;      // неразрывный пробел: «₽» не уедет на новую строку
}

/** Оплата работы одной строкой: «80 000 ₽/мес», «1 500 ₽/ч», «за результат»; пусто, если не указана. */
function payText(job) {
  if (!job || !job.pay_type) return '';
  const amount = Number(job.pay_amount);
  if (job.pay_type === 'project') return amount > 0 ? `за результат, обычно ${fmtMoney(amount)}` : 'за результат';
  if (!(amount > 0)) return '';
  return job.pay_type === 'hour' ? `${fmtMoney(amount)}/ч` : `${fmtMoney(amount)}/мес`;
}

/** Работа «за результат»: деньги за задачу пишутся у самой задачи. */
function isProjectJob(job) { return !!job && job.pay_type === 'project'; }

/**
 * Работа «за результат» в месяце: задачи с суммой, у которых СРОК СДАЧИ в этом месяце
 * (за результат платят, когда его сдали, а не когда над ним сидели).
 * total — все суммы, done — суммы уже сделанных задач, hours — их часы.
 */
function projectStats(jobId, now = new Date()) {
  const month = iso(now).slice(0, 7);
  const list = tasks.filter((t) => t.job_id === jobId && Number(t.price) > 0
    && String(t.deadline).slice(0, 7) === month);
  const sum = (arr, k) => arr.reduce((s, t) => s + Number(t[k]), 0);
  return { count: list.length, total: sum(list, 'price'), done: sum(list.filter((t) => t.done), 'price'),
    hours: sum(list, 'hours') };
}

/**
 * Деньги за месяц по всем работам: оклады целиком + почасовые ставки × часы задач этого месяца
 * (и сделанных, и запланированных) + суммы задач «за результат» со сроком в этом месяце.
 * null — если оплата не указана ни у одной работы.
 */
function monthMoney(now = new Date()) {
  let fixed = 0, hourly = 0, project = 0, projectDone = 0, hasProject = false, any = false;
  jobs.forEach((j) => {
    if (isProjectJob(j)) {
      const st = projectStats(j.id, now);
      any = true; hasProject = true;
      project += st.total; projectDone += st.done;
      return;
    }
    const amount = Number(j.pay_amount);
    if (!j.pay_type || !(amount > 0)) return;
    any = true;
    if (j.pay_type === 'month') fixed += amount;
    else hourly += amount * monthHoursOfJob(j.id, now);
  });
  return any ? { total: fixed + hourly + project, fixed, hourly, project, projectDone, hasProject } : null;
}

/**
 * Сколько выходит за час: по окладу — оклад ÷ часы задач месяца;
 * «за результат» — суммы задач ÷ их часы. У почасовой ставки это и есть ставка.
 */
function effectiveRate(job, now = new Date()) {
  if (isProjectJob(job)) {
    const st = projectStats(job.id, now);
    return st.hours ? st.total / st.hours : null;
  }
  if (!job || job.pay_type !== 'month' || !(Number(job.pay_amount) > 0)) return null;
  const h = monthHoursOfJob(job.id, now);
  return h ? Number(job.pay_amount) / h : null;
}

/** Проверка карточки работы. Возвращает { row } или { error, field }. */
function validateJob(v, id) {
  const name = String(v.name || '').trim();
  if (!name) return { error: 'Введите название работы.', field: 'name' };
  if (jobs.some((j) => j.id !== id && j.name.toLowerCase() === name.toLowerCase())) {
    return { error: 'Работа с таким названием уже есть.', field: 'name' };
  }
  const payType = ['month', 'hour', 'project'].includes(v.pay_type) ? v.pay_type : null;
  let amount = null;
  const raw = String(v.pay_amount == null ? '' : v.pay_amount).replace(/\s/g, '').replace(',', '.');
  // у «за результат» сумма в карточке необязательна: это лишь обычная цена, точная — у каждой задачи
  if (payType && !(payType === 'project' && !raw)) {
    amount = Number(raw);
    if (!raw || !Number.isFinite(amount) || amount <= 0) {
      const what = { hour: 'Укажите ставку за час — число больше 0.', month: 'Укажите оклад в месяц — число больше 0.',
        project: 'Обычная цена — число больше 0 (или оставьте поле пустым).' };
      return { error: what[payType], field: 'pay_amount' };
    }
    if (amount > 100000000) return { error: 'Слишком большая сумма — проверьте, нет ли лишних нулей.', field: 'pay_amount' };
    amount = Math.round(amount * 100) / 100;
  }
  const notes = String(v.notes || '').trim();
  if (notes.length > 1000) return { error: 'Заметки — не больше 1000 символов.', field: 'notes' };
  return { row: { name, color: v.color || '#4f7cff', notes: notes || null,
    pay_type: payType, pay_amount: payType ? amount : null } };
}

/** В базе ещё нет новых колонок (не выполнен SQL из README)? */
function isMissingColumn(error) {
  const m = String((error && error.message) || '');
  return !!error && (error.code === 'PGRST204' || error.code === '42703'
    || (/column/i.test(m) && /(pay_type|pay_amount|notes|price)/.test(m)));
}

/** Карточка работы: название, цвет, оплата, заметки. Показывается под строкой работы. */
function jobEditor(j) {
  const monthName = MONTHS_IN[new Date().getMonth()];
  const monthH = monthHoursOfJob(j.id);
  const rate = effectiveRate(j);
  let insight = '';
  if (j.pay_type === 'month' && rate) {
    insight = `В ${monthName} по задачам ${fmtHours(monthH)} → ≈ ${fmtMoney(rate)} за час.`;
  } else if (j.pay_type === 'hour' && Number(j.pay_amount) > 0) {
    insight = `В ${monthName} по задачам ${fmtHours(monthH)} → ≈ ${fmtMoney(Number(j.pay_amount) * monthH)}.`;
  } else if (isProjectJob(j)) {
    const st = projectStats(j.id);
    insight = st.count
      ? `В ${monthName} сдать ${st.count} ${plural(st.count, 'задачу', 'задачи', 'задач')} на ${fmtMoney(st.total)}`
        + `${st.done ? `, уже сделано на ${fmtMoney(st.done)}` : ''}`
        + `${st.hours ? `; по часам выходит ≈ ${fmtMoney(st.total / st.hours)} за час` : ''}.`
      : `В ${monthName} задач с суммой пока нет. Сумму пишите у задачи — поле «Оплата за задачу» появится в форме.`;
  }
  const opt = (value, label) => `<option value="${value}" ${(j.pay_type || '') === value ? 'selected' : ''}>${label}</option>`;
  return `<li class="job-editor">
    <form data-job-form="${j.id}" novalidate>
      <div class="inline-form">
        <input type="text" name="name" maxlength="40" value="${esc(j.name)}" aria-label="Название работы">
        <input type="color" name="color" value="${esc(j.color)}" title="Цвет работы" aria-label="Цвет работы">
      </div>
      <div class="two">
        <label>Оплата
          <select name="pay_type">${opt('', 'не указана')}${opt('month', 'оклад в месяц')}${opt('hour', 'ставка за час')}${opt('project', 'за результат')}</select>
        </label>
        <label>Сумма, ₽
          <input type="number" name="pay_amount" min="0" step="100" inputmode="decimal"
                 value="${j.pay_amount != null ? esc(j.pay_amount) : ''}">
        </label>
      </div>
      <p class="muted small pay-help"><b>За результат</b> — сумма пишется у каждой задачи; здесь можно
        указать обычную цену (необязательно).</p>
      <label>Заметки
        <textarea name="notes" rows="3" maxlength="1000"
                  placeholder="Контакт, где приходят задачи, условия, дни выплат…">${esc(j.notes || '')}</textarea>
      </label>
      ${insight ? `<p class="muted small insight">${insight}</p>` : ''}
      <p class="field-error" data-job-error="${j.id}" role="alert"></p>
      <div class="row">
        <button type="submit" class="btn small primary">Сохранить</button>
        <button type="button" class="btn small ghost" data-cancel-job-edit="1">Отмена</button>
      </div>
      <p class="muted small">Оплату видите только вы: в панель метрик она не попадает.</p>
    </form>
  </li>`;
}

function startEditJob(id) {
  editingJobId = editingJobId === id ? null : id;
  pendingDelete = null;
  render();
  const field = document.querySelector(`[data-job-form="${id}"] input[name="name"]`);
  if (field) field.focus();
}

async function saveJob(id, form) {
  const job = jobById(id);
  const key = `job:${id}`;
  if (!job || busy.has(key)) return;
  const f = form.elements;
  const errEl = form.querySelector('[data-job-error]');
  errEl.textContent = '';
  const res = validateJob({ name: f.name.value, color: f.color.value, pay_type: f.pay_type.value,
    pay_amount: f.pay_amount.value, notes: f.notes.value }, id);
  if (res.error) {
    errEl.textContent = res.error;
    if (f[res.field] && f[res.field].focus) f[res.field].focus();
    logEvent('validation_error', { field: `job_${res.field}`, message: res.error });
    return;
  }
  if (!navigator.onLine) { errEl.textContent = 'Нет интернета — изменения не сохранятся. Попробуйте позже.'; return; }
  busy.add(key);
  try {
    let { data, error } = await sb.from('jobs').update(res.row).eq('id', id).select().single();
    let partial = false;
    if (error && isMissingColumn(error)) {
      // В базе ещё нет колонок для оплаты и заметок — сохраняем хотя бы название и цвет.
      ({ data, error } = await sb.from('jobs').update({ name: res.row.name, color: res.row.color })
        .eq('id', id).select().single());
      partial = true;
    }
    if (error && error.code === '23514' && res.row.pay_type === 'project') {
      // старое ограничение в базе знает только «оклад» и «ставку»
      errEl.textContent = 'Вариант «за результат» заработает после обновления базы: выполните в Supabase блок «1б» из schema.sql.';
      return;
    }
    if (error) throw error;
    jobs = jobs.map((j) => (j.id === id ? data : j));
    editingJobId = null;
    // сумму в событие не пишем: зарплата — личное, в аналитике ей не место
    logEvent('job_updated', { job_id: id, has_pay: !!res.row.pay_type, has_notes: !!res.row.notes, partial },
      !!job.is_demo);
    render();
    if (partial) toast('Название и цвет сохранены. Оплата и заметки — после обновления базы (SQL в README).', 'err');
    else toast('Работа сохранена', 'ok');
  } catch (error) {
    errEl.textContent = 'Не удалось сохранить. Проверьте связь и попробуйте снова.';
    logEvent('save_failed', { what: 'job_update', message: String(error.message || error) });
  } finally {
    busy.delete(key);
  }
}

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
      const active = jobFilter === j.id;
      const pay = payText(j);
      return `<li class="job ${active ? 'active' : ''}">
        <span class="dot" style="background:${esc(j.color)}"></span>
        <button type="button" class="job-main" data-filter-job="${j.id}" aria-pressed="${active}"
                title="${active ? 'Показать все работы' : 'Показать на неделе только эту работу'}">
          <span class="name">${esc(j.name)}${j.is_demo ? ' <span class="tag demo">демо</span>' : ''}</span>
          <span class="job-sub">${count} ${plural(count, 'задача', 'задачи', 'задач')} · ${fmtHours(weekHoursOfJob(j.id))} на неделе${pay ? ` · <span class="nw">${esc(pay)}</span>` : ''}</span>
          ${j.notes ? `<span class="job-notes">${esc(j.notes)}</span>` : ''}
        </button>
        <button class="btn small ghost icon" data-edit-job="${j.id}" title="Карточка работы: название, цвет, оплата, заметки"
                aria-label="Изменить работу ${esc(j.name)}" aria-expanded="${editingJobId === j.id}">✎</button>
        <button class="btn small ghost danger icon" data-del-job="${j.id}" title="Удалить работу"
                aria-label="Удалить работу ${esc(j.name)}">✕</button>
      </li>
      ${editingJobId === j.id ? jobEditor(j) : ''}
      ${confirming ? `<li class="confirm">
        Удалить работу «${esc(j.name)}»? Вместе с ней удалятся её задачи (${count}).
        <div class="row">
          <button class="btn small danger" data-del-job-yes="${j.id}">Да, удалить</button>
          <button class="btn small ghost" data-cancel-del="1">Отмена</button>
        </div></li>` : ''}`;
    }).join('');
  }

  const money = monthMoney();
  const box = $('moneyTotal');
  box.classList.toggle('hidden', !money);
  if (money) {
    const parts = [];
    if (money.fixed) parts.push(`оклады ${fmtMoney(money.fixed)}`);
    if (money.hourly) parts.push(`почасовая ${fmtMoney(money.hourly)}`);
    if (money.hasProject) {
      parts.push(money.project ? `за результат ${fmtMoney(money.project)}${money.projectDone
        ? ` (сделано на ${fmtMoney(money.projectDone)})` : ''}` : 'за результат — пока нет задач с суммой');
    }
    box.innerHTML = `<b>Доход в ${MONTHS_IN[new Date().getMonth()]} ≈ ${fmtMoney(money.total)}</b>
      ${parts.length > 1 || money.hourly || money.hasProject ? `<span class="muted small"
        title="Почасовая — ставка × часы задач месяца. За результат — суммы задач со сроком сдачи в этом месяце.">${parts.join(' + ')}</span>` : ''}`;
  } else box.innerHTML = '';

  const keep = select.value;
  select.innerHTML = jobs.length
    ? jobs.map((j) => `<option value="${j.id}">${esc(j.name)}${j.is_demo ? ' (демо)' : ''}</option>`).join('')
    : '<option value="">— сначала добавьте работу —</option>';
  if (keep && jobs.some((j) => j.id === keep)) select.value = keep;
  fillHours();
  syncPriceField();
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
    logEvent('job_created', { job_id: data.id });
    toast('Работа добавлена', 'ok');
    render();
    $('taskJob').value = data.id;             // новую работу сразу выбираем в форме задачи
  } catch (error) {
    showError('jobError', 'Не удалось сохранить работу. Проверьте связь и попробуйте снова.');
    logEvent('save_failed', { what: 'job', message: String(error.message || error) });
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

async function deleteJob(id) {
  if (busy.has(id)) return;                   // «Да, удалить» нажали дважды
  busy.add(id);
  const job = jobById(id);
  try {
    const { error } = await sb.from('jobs').delete().eq('id', id);
    if (error) throw error;
    jobs = jobs.filter((j) => j.id !== id);
    tasks = tasks.filter((t) => t.job_id !== id);
    pendingDelete = null;
    logEvent('job_deleted', { job_id: id }, !!(job && job.is_demo));
    toast('Работа удалена', 'ok');
    if (editingId && !tasks.some((t) => t.id === editingId)) resetTaskForm();
    else render();
  } catch (error) {
    toast('Не удалось удалить работу.', 'err');
    logEvent('save_failed', { what: 'job_delete', message: String(error.message || error) });
  } finally {
    busy.delete(id);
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
    price: $('taskPrice').value,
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
  if (title.length > 120) {
    showError('taskError', `Название длиннее 120 символов (${title.length}) — сократите его.`, $('taskTitle'), 'task_title_long');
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
  const row = {
    title,
    job_id: form.job_id,
    deadline: form.deadline,
    plan_date: form.plan_date,
    hours: Math.round(hours * 10) / 10,
  };
  // сумма — только у работ «за результат»; у остальных поле price в запрос не попадает вовсе
  if (isProjectJob(jobById(form.job_id))) {
    const raw = String(form.price == null ? '' : form.price).replace(/\s/g, '').replace(',', '.');
    const price = Number(raw);
    if (raw && (!Number.isFinite(price) || price < 0 || price > 100000000)) {
      showError('taskError', 'Оплата за задачу — число от 0 до 100 000 000 (или оставьте поле пустым).',
        $('taskPrice'), 'task_price');
      return null;
    }
    row.price = raw ? Math.round(price * 100) / 100 : null;
  }
  return row;
}

/** Поле «Оплата за задачу» видно, только если выбрана работа «за результат». */
function syncPriceField() {
  const job = jobById($('taskJob').value);
  const on = isProjectJob(job);
  $('priceBox').classList.toggle('hidden', !on);
  const usual = on && Number(job.pay_amount) > 0 ? Number(job.pay_amount) : 0;
  $('priceChips').innerHTML = usual
    ? `<button type="button" class="chip ${Number($('taskPrice').value) === usual ? 'on' : ''}" data-price="${usual}">обычная цена ${fmtMoney(usual)}</button>`
    : '';
}

function pickPrice(value) {
  $('taskPrice').value = value;
  quickPicks += 1;
  syncPriceField();
}

/** В базе ещё нет колонки price (не выполнен блок «1б») — сохраняем задачу без суммы, но сохраняем. */
async function withoutPriceIfMissing(run, row) {
  let res = await run(row);
  if (res.error && 'price' in row && isMissingColumn(res.error)) {
    const { price, ...rest } = row;
    res = { ...(await run(rest)), priceLost: true };
  }
  return res;
}

function resetTaskForm() {
  const keepJob = $('taskJob').value;   // следующую задачу чаще всего добавляют к той же работе
  editingId = null;
  pendingRequest = null;
  entrySource = 'form';
  quickPicks = 0;
  autoHours = null;
  $('taskForm').reset();
  $('taskJob').value = keepJob;
  $('taskFormTitle').textContent = 'Новая задача';
  $('taskSubmit').textContent = 'Добавить задачу';
  $('taskCancel').classList.add('hidden');
  clearErrors($('taskForm'), 'taskError');
  prefillDates();
  render();                              // снимает подсветку «редактируется» с карточки
}

function prefillDates() {
  const today = iso(new Date());
  if (!$('taskPlan').value) $('taskPlan').value = today;
  if (!$('taskDeadline').value) $('taskDeadline').value = today;
  syncPlanMax();
  fillHours();
  syncChips();
}

/** В календаре «Когда делаю» дни после срока сдачи становятся недоступны. */
function syncPlanMax() {
  $('taskPlan').max = $('taskDeadline').value || '';
}

/**
 * Дата для быстрой кнопки:
 *  today — сегодня; tomorrow — завтра;
 *  fri — ближайшая пятница (сегодня, если сегодня пятница; в выходные — следующая);
 *  mon — следующий понедельник (всегда после сегодня).
 */
function quickDate(when, now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const wd = (today.getDay() + 6) % 7;            // пн = 0 … вс = 6
  if (when === 'today') return iso(today);
  if (when === 'tomorrow') return iso(addDays(today, 1));
  if (when === 'fri') return iso(addDays(today, (4 - wd + 7) % 7));
  if (when === 'mon') return iso(addDays(today, 7 - wd));
  return '';
}

/** Подсветить быстрые кнопки, совпадающие с тем, что сейчас в полях; подписать «пт 11», «пн 14». */
function syncChips() {
  document.querySelectorAll('[data-when]').forEach((b) => {
    const date = quickDate(b.dataset.when);
    const d = fromIso(date);
    if (b.dataset.when === 'fri' || b.dataset.when === 'mon') {
      b.textContent = `${b.dataset.when === 'fri' ? 'пт' : 'пн'} ${d.getDate()}`;
    }
    b.title = `${WEEKDAYS[(d.getDay() + 6) % 7]}, ${humanDate(date)}`;
    const on = $(b.dataset.dateFor).value === date;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  });
  const hours = Number(String($('taskHours').value).replace(',', '.'));
  document.querySelectorAll('[data-hours]').forEach((b) => {
    const on = hours === Number(b.dataset.hours);
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  });
}

/** Быстрая кнопка даты. Если срок поставили раньше дня работы — день работы сдвигаем на срок:
    иначе форма всё равно не сохранится. (Только для кнопок: при ручном вводе даты по цифрам
    промежуточные значения вроде «0002-12-10» сдвинули бы день работы в никуда.) */
function pickDate(fieldId, when) {
  $(fieldId).value = quickDate(when);
  quickPicks += 1;
  if (fieldId === 'taskDeadline') {
    const plan = $('taskPlan');
    if (plan.value && plan.value > $('taskDeadline').value) plan.value = $('taskDeadline').value;
    syncPlanMax();
  }
  syncChips();
}

function pickHours(value) {
  $('taskHours').value = value;
  autoHours = null;                       // выбрал человек — при смене работы не перезаписываем
  quickPicks += 1;
  syncChips();
}

function readJobHours() {
  try { return JSON.parse(localStorage.getItem(HOURS_KEY) || '{}'); }
  catch { return {}; }
}

function rememberHours(jobId, hours) {
  const map = readJobHours();
  map[jobId] = hours;
  try { localStorage.setItem(HOURS_KEY, JSON.stringify(map)); }
  catch { /* localStorage недоступен — просто не запоминаем */ }
}

/** Часы по умолчанию для работы: сколько ставили в прошлый раз, иначе 1 ч. */
function defaultHours(jobId) {
  const h = Number(readJobHours()[jobId]);
  return h > 0 && h <= 24 ? h : 1;
}

/**
 * Подставить часы для выбранной работы — только если поле пустое или в нём наше же
 * автоматическое значение. То, что человек ввёл сам, не трогаем. При правке задачи не трогаем.
 */
function fillHours() {
  if (editingId) return;
  const field = $('taskHours');
  if (field.value !== '' && String(field.value) !== String(autoHours)) return;
  autoHours = defaultHours($('taskJob').value);
  field.value = String(autoHours);
  syncChips();
}

/** Кнопка «+» в дне недели: форма открывается с этим днём как днём работы. */
function addOnDay(dayIso) {
  if (editingId) resetTaskForm();
  pendingDelete = null;
  $('taskPlan').value = dayIso;
  // срок — не раньше этого дня, иначе задача не сохранится; если срок уже позже — оставляем
  if (!$('taskDeadline').value || $('taskDeadline').value < dayIso) $('taskDeadline').value = dayIso;
  syncPlanMax();
  syncChips();
  entrySource = 'day_plus';
  clearErrors($('taskForm'), 'taskError');
  const card = $('taskCard');
  card.scrollIntoView({ behavior: 'smooth', block: 'center' });
  card.classList.remove('flash');
  void card.offsetWidth;                  // перезапуск анимации подсветки
  card.classList.add('flash');
  $('taskTitle').focus({ preventScroll: true });
}

/* ---------- Ввод задачи одной строкой (без ИИ, обычный разбор) ---------- */

const WD_FORMS = [
  ['пн', 'понедельник', 'понедельника', 'понедельнику'],
  ['вт', 'вторник', 'вторника', 'вторнику'],
  ['ср', 'среда', 'среду', 'среды', 'среде'],
  ['чт', 'четверг', 'четверга', 'четвергу'],
  ['пт', 'пятница', 'пятницу', 'пятницы', 'пятнице'],
  ['сб', 'суббота', 'субботу', 'субботы', 'субботе'],
  ['вс', 'воскресенье', 'воскресенья', 'воскресенью'],
];
const MONTH_KEYS = ['янв', 'фев', 'мар', 'апр', 'ма', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const MONTH_ALT = 'январ[яь]|феврал[яь]|марта?|апрел[яь]|ма[йя]|июн[яь]|июл[яь]|августа?|сентябр[яь]|'
  + 'октябр[яь]|ноябр[яь]|декабр[яь]|янв|фев|мар|апр|июн|июл|авг|сент?|окт|ноя|дек';
const WD_ALT = WD_FORMS.flat().sort((a, b) => b.length - a.length).join('|');
// [до|к|срок] или [в|на] + дата. Слово «до…» внутри «доклад» не ловится: после предлога нужен пробел и дата.
const DATE_RE = new RegExp(`(^|\\s)(?:(до|к|ко|срок|дедлайн)\\s+|(в|во|на)\\s+)?`
  + `(сегодня|послезавтра|завтра|${WD_ALT}|\\d{1,2}[./]\\d{1,2}(?:[./]\\d{2,4})?|\\d{1,2}\\s+(?:${MONTH_ALT})\\.?)`
  + '(?=$|[\\s.,!?;:])', 'gi');
const HOURS_RE = /(^|\s)(?:на\s+)?(\d+(?:[.,]\d+)?)\s*(?:ч|час|часа|часов|h)\.?(?=$|[\s,!?;:])/i;
const MIN_RE = /(^|\s)(?:на\s+)?(\d+)\s*(?:мин|минут|минуты|минуту)\.?(?=$|[\s,!?;:])/i;
const HALF_RE = /(^|\s)(?:на\s+)?полчаса(?=$|[\s.,!?;:])/i;
// сумма: «5000₽», «5 000 р», «5000 руб», «5к», «1,5к», «5 тыс»
const PRICE_RE = /(^|\s)(\d{1,3}(?:[ \u00a0]\d{3})+|\d+)(?:[.,](\d{1,2}))?(?:\s*(?:₽|р|руб|рублей|рубля)\.?|(к|k)|\s*(тыс(?:яч)?)\.?)(?=$|[\s,!?;:])/i;

function monthIndex(word) {
  const w = word.toLowerCase();
  for (let i = 0; i < MONTH_KEYS.length; i++) {
    if (i === 4) { if (/^ма[йя]$/.test(w)) return 4; continue; }
    if (w.startsWith(MONTH_KEYS[i])) return i;
  }
  return -1;
}

/** «завтра», «пятницу», «12.12», «5 января» → "ГГГГ-ММ-ДД" (или null, если такой даты нет). */
function resolveDateWord(word, now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const w = String(word).toLowerCase().replace(/\.$/, '').replace(/\s+/g, ' ');
  if (w === 'сегодня') return iso(today);
  if (w === 'завтра') return iso(addDays(today, 1));
  if (w === 'послезавтра') return iso(addDays(today, 2));
  const wdIdx = WD_FORMS.findIndex((forms) => forms.includes(w));
  if (wdIdx >= 0) return iso(addDays(today, (wdIdx - (today.getDay() + 6) % 7 + 7) % 7));   // ближайший, сегодня — если совпал
  let day; let month; let year = null;
  let m = w.match(/^(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?$/);
  if (m) {
    day = Number(m[1]); month = Number(m[2]) - 1;
    if (m[3]) year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  } else {
    m = w.match(/^(\d{1,2}) (\S+)$/);
    if (!m) return null;
    day = Number(m[1]); month = monthIndex(m[2]);
    if (month < 0) return null;
  }
  let d = new Date(year === null ? today.getFullYear() : year, month, day);
  if (d.getMonth() !== month || d.getDate() !== day) return null;          // 31.02 и т. п.
  if (year === null && d < today) d = new Date(today.getFullYear() + 1, month, day);   // «до 05.01» в декабре — январь
  return iso(d);
}

/** Найти работу по «#…»: сначала полное название (можно из нескольких слов), потом по началу слова. */
function matchJobTag(text, jobsList) {
  const i = text.indexOf('#');
  if (i < 0) return null;
  const after = text.slice(i + 1).toLowerCase().replace(/_/g, ' ');
  const norm = (s) => String(s).toLowerCase().replace(/^демо:\s*/, '').replace(/[_\s]+/g, ' ').trim();
  let best = null;
  jobsList.forEach((j) => {
    [j.name, j.name.replace(/^демо:\s*/i, '')].forEach((variant) => {
      const v = variant.toLowerCase();
      if (v && after.startsWith(v) && /^($|[\s.,!?;:])/.test(after.slice(v.length))
          && (!best || v.length > best.len)) best = { job: j, len: v.length };
    });
  });
  if (best) return { job: best.job, problem: null, start: i, end: i + 1 + best.len, tag: text.slice(i + 1, i + 1 + best.len) };
  const word = (text.slice(i + 1).match(/^[^\s#.,!?;:]+/) || [''])[0];
  if (!word) return { job: null, problem: 'not_found', start: i, end: i + 1, tag: '' };
  const w = norm(word);
  const starts = jobsList.filter((j) => norm(j.name).startsWith(w));
  const found = starts.length ? starts : jobsList.filter((j) => norm(j.name).includes(w));
  return { job: found.length === 1 ? found[0] : null,
    problem: found.length === 1 ? null : (found.length ? 'ambiguous' : 'not_found'),
    start: i, end: i + 1 + word.length, tag: word };
}

/**
 * Разбор строки вида «Отчёт для клиента до пт 3ч #Клиент А».
 *  «до/к/срок + дата» — срок сдачи; «в/на + дата» или просто дата — день работы;
 *  «3ч», «2,5 часа», «30 мин», «полчаса» — часы; «#название» — работа; остальное — название задачи.
 * Чего нет в строке — подставляется: работа из формы, срок = день работы (или наоборот), сегодня.
 */
function parseQuickLine(text, now = new Date(), jobsList = jobs, fallbackJobId = '') {
  let rest = ` ${String(text || '')} `;
  const out = { deadline: null, plan: null, hours: null, price: null, jobId: null, jobTag: null, jobProblem: null };

  const tag = matchJobTag(rest, jobsList);
  if (tag) {
    out.jobTag = tag.tag;
    if (tag.job) out.jobId = tag.job.id; else out.jobProblem = tag.problem;
    rest = `${rest.slice(0, tag.start)} ${rest.slice(tag.end)}`;
  }

  let m = rest.match(HOURS_RE);
  if (m) out.hours = Number(m[2].replace(',', '.'));
  else if ((m = rest.match(MIN_RE))) out.hours = Math.max(0.1, Math.round((Number(m[2]) / 60) * 10) / 10);
  else if ((m = rest.match(HALF_RE))) out.hours = 0.5;
  if (m) rest = rest.replace(m[0], `${m[1]} `);

  const pm = rest.match(PRICE_RE);
  if (pm) {
    const value = Number(`${pm[2].replace(/[ \u00a0]/g, '')}.${pm[3] || 0}`) * (pm[4] || pm[5] ? 1000 : 1);
    out.price = Math.round(value * 100) / 100;
    rest = rest.replace(pm[0], `${pm[1]} `);
  }

  rest = rest.replace(DATE_RE, (all, lead, dlWord, planWord, core) => {
    const date = resolveDateWord(core, now);
    if (!date) return all;
    if (dlWord) { if (out.deadline) return all; out.deadline = date; return `${lead} `; }
    if (out.plan) return all;
    out.plan = date;
    return `${lead} `;
  });

  out.title = rest.replace(/\s+/g, ' ').trim().replace(/^[-–—,.:;\s]+|[-–—,:;\s]+$/g, '');
  out.recognized = { deadline: !!out.deadline, plan: !!out.plan, hours: out.hours !== null, job: !!out.jobId,
    price: out.price !== null };
  if (!out.jobId && !out.jobProblem && fallbackJobId) out.jobId = fallbackJobId;
  const todayIso = iso(now);
  if (out.deadline && !out.plan) out.plan = out.deadline < todayIso ? out.deadline : todayIso;
  if (out.plan && !out.deadline) out.deadline = out.plan;
  if (!out.plan) { out.plan = todayIso; out.deadline = todayIso; }
  return out;
}

const QUICK_HINT = 'Например: <i>Отчёт до пт 3ч #Клиент</i>. Срок — «до пт», «до 12.12»; '
  + 'день работы — «в чт», «завтра»; часы — «3ч», «30 мин»; работа — «#название»; '
  + 'сумма для работ «за результат» — «5000₽», «5к».';

/** Под строкой — что получится, ещё до Enter. */
function renderQuickPreview() {
  const el = $('quickPreview');
  const text = $('quickLine').value;
  if (!text.trim()) { el.innerHTML = QUICK_HINT; return; }
  const r = parseQuickLine(text, new Date(), jobs, $('taskJob').value);
  const job = jobById(r.jobId);
  const dflt = ' <span class="muted">(по умолчанию)</span>';
  let jobPart;
  if (r.jobProblem) {
    jobPart = `<span class="warn">работа «#${esc(r.jobTag)}» ${r.jobProblem === 'ambiguous' ? 'подходит к нескольким — уточните' : 'не найдена'}</span>`;
  } else jobPart = job ? `${esc(job.name)}${r.recognized.job ? '' : dflt}` : '<span class="warn">сначала добавьте работу</span>';
  const parts = [
    r.title ? `«${esc(r.title)}»` : '<span class="warn">нет названия</span>',
    jobPart,
    `срок ${shortDate(r.deadline)}${r.recognized.deadline ? '' : dflt}`,
    `делаю ${shortDate(r.plan)}${r.recognized.plan ? '' : dflt}`,
    r.hours !== null ? fmtHours(r.hours) : `${fmtHours(defaultHours(r.jobId))}${dflt}`,
  ];
  if (r.price !== null) {
    parts.push(isProjectJob(job) ? fmtMoney(r.price)
      : `<span class="warn">${fmtMoney(r.price)} не учтётся: у этой работы оплата не «за результат»</span>`);
  }
  el.innerHTML = `Получится: ${parts.join(' · ')}. <b>Enter</b> — добавить.`;
}

/** Enter в строке: разбираем, заполняем форму и сохраняем. Не вышло — всё остаётся в форме с ошибкой. */
async function submitQuick(event) {
  event.preventDefault();
  const text = $('quickLine').value;
  if (!text.trim()) { $('quickLine').focus(); return false; }
  const r = parseQuickLine(text, new Date(), jobs, $('taskJob').value);
  if (editingId) resetTaskForm();
  clearErrors($('taskForm'), 'taskError');
  $('taskTitle').value = r.title;
  if (r.jobId) $('taskJob').value = r.jobId;
  $('taskDeadline').value = r.deadline;
  $('taskPlan').value = r.plan;
  $('taskHours').value = String(r.hours !== null ? r.hours : defaultHours(r.jobId));
  $('taskPrice').value = r.price !== null ? String(r.price) : '';
  syncPriceField();
  autoHours = r.hours !== null ? null : Number($('taskHours').value);
  syncPlanMax();
  syncChips();
  entrySource = 'quick_line';
  quickPicks = 0;
  if (r.jobProblem) {
    showError('taskError', r.jobProblem === 'ambiguous'
      ? `«#${r.jobTag}» подходит к нескольким работам — выберите нужную в «От какой работы» и нажмите «Добавить задачу».`
      : `Работы «#${r.jobTag}» нет — выберите её в «От какой работы» и нажмите «Добавить задачу».`,
    $('taskJob'), 'quick_job');
    return false;
  }
  const ok = await submitTask({ preventDefault() {} });
  if (ok) {
    $('quickLine').value = '';
    renderQuickPreview();
    if (window.matchMedia && window.matchMedia('(min-width: 901px)').matches) $('quickLine').focus();
  }
  return ok;
}

/** После сохранения курсор снова в «Что сделать» — удобно добавлять задачи подряд.
    На телефоне не делаем: всплывёт клавиатура и закроет неделю. */
function focusTitle() {
  if (window.matchMedia && window.matchMedia('(min-width: 901px)').matches) $('taskTitle').focus();
}

const PRICE_LOST = 'Задача сохранена, а сумма — нет: выполните в Supabase блок «1б» из schema.sql.';
async function notifyTelegramOverload(dayIso, hours) {
  const message = [
    '⚠️ В Мультиплане обнаружена перегрузка!',
    `Дата: ${humanDate(dayIso)}`,
    `Запланировано: ${fmtHours(hours)} при лимите ${DAY_LIMIT} ч.`,
    'Рекомендуем перенести часть задач на другие дни.'
  ].join('\n');

  try {
    const { error } = await sb.functions.invoke('send-telegram', {
      body: { message }
    });

    if (error) throw error;
    console.info('Telegram overload notification sent');
  } catch (error) {
    // Ошибка Telegram не должна мешать сохранению задачи.
    console.error('Telegram notification failed:', error);
  }
}

async function notifyTelegramOverload(dayIso, hours) {
  const message = [
    '⚠️ В Мультиплане обнаружена перегрузка!',
    `Дата: ${humanDate(dayIso)}`,
    `Запланировано: ${fmtHours(hours)} при лимите ${DAY_LIMIT} ч.`,
    'Рекомендуем перенести часть задач на другие дни.'
  ].join('\n');

  try {
    const { error } = await sb.functions.invoke('send-telegram', {
      body: { message }
    });

    if (error) throw error;
    console.info('Telegram overload notification sent');
  } catch (error) {
    // Ошибка Telegram не должна мешать сохранению задачи.
    console.error('Telegram notification failed:', error);
  }
}

async function submitTask(event) {
  event.preventDefault();
  const btn = $('taskSubmit');
  if (btn.disabled) return false;                // идёт сохранение — второй клик игнорируем
  clearErrors($('taskForm'), 'taskError');

  const row = validateTask(readTaskForm());
  if (!row) return false;                        // форма НЕ очищается

  if (!navigator.onLine) {
    showError('taskError', 'Нет интернета — задача не сохранится. Текст сохранён в форме, попробуйте позже.',
      null, 'offline');
    return false;
  }

  btn.disabled = true;                           // защита от двойного нажатия №1
  btn.textContent = 'Сохраняем…';
  const wasEditing = editingId;

  try {
    if (editingId) {
      const { data, error, priceLost } = await withoutPriceIfMissing(
        (r) => sb.from('tasks').update(r).eq('id', editingId).select().single(), row);
      if (error) throw error;
      tasks = tasks.map((t) => (t.id === data.id ? data : t));
      logEvent('task_updated', { task_id: data.id }, !!data.is_demo);
      toast(priceLost ? PRICE_LOST : 'Задача обновлена', priceLost ? 'err' : 'ok');
    } else {
      // Защита от повтора №2. id запроса привязан к содержимому формы и живёт до успеха.
      // Если ответ потерялся (задача в базе уже есть, а мы увидели ошибку сети)
      // и человек жмёт ещё раз, уйдёт ТОТ ЖЕ id — база отклонит дубль (код 23505).
      // Раньше id был новым на каждое нажатие, и такой повтор создавал вторую задачу.
      const key = JSON.stringify(row);
      if (!pendingRequest || pendingRequest.key !== key) pendingRequest = { key, id: newRequestId() };
      const { data, error, priceLost } = await withoutPriceIfMissing((r) => sb.from('tasks')
        .insert({ ...r, user_id: user.id, client_request_id: pendingRequest.id })
        .select().single(), row);
      if (error) {
        if (error.code === '23505' || String(error.message).includes('client_request_id')) {
          toast('Эта задача уже сохранена — повтор не создал дубль', 'ok');
          weekStart = mondayOf(fromIso(row.plan_date));
          resetTaskForm();
          await loadAll();
          return true;
        }
        throw error;
      }
            const previousLoad = loadOfDay(data.plan_date);
      tasks.push(data);

      const currentLoad = loadOfDay(data.plan_date);

      if (previousLoad <= DAY_LIMIT && currentLoad > DAY_LIMIT) {
        void notifyTelegramOverload(data.plan_date, currentLoad);
      }

      rememberHours(row.job_id, row.hours);
      // сумму не пишем, только «есть ли она»: деньги — личное
      logEvent('task_created', { task_id: data.id, hours: row.hours, source: entrySource, quick_picks: quickPicks,
        has_price: Number(row.price) > 0 });
      toast(priceLost ? PRICE_LOST : 'Задача сохранена', priceLost ? 'err' : 'ok');
    }
    weekStart = mondayOf(fromIso(row.plan_date));   // показываем неделю, куда попала задача
    resetTaskForm();
    focusTitle();
    return true;
  } catch (error) {
    showError('taskError', 'Не удалось сохранить. Данные остались в форме — попробуйте ещё раз.');
    logEvent('save_failed', { what: wasEditing ? 'task_update' : 'task_create',
      message: String(error.message || error) });
    return false;
  } finally {
    btn.disabled = false;
    // подпись — по текущему режиму формы: после сохранения правки она снова «Добавить задачу»
    btn.textContent = editingId ? 'Сохранить изменения' : 'Добавить задачу';
  }
}

function startEdit(id) {
  const task = tasks.find((t) => t.id === id);
  if (!task) return;
  editingId = id;
  pendingDelete = null;
  pendingRequest = null;
  $('taskTitle').value = task.title;
  $('taskJob').value = task.job_id;
  $('taskDeadline').value = task.deadline;
  $('taskPlan').value = task.plan_date;
  $('taskHours').value = task.hours;
  $('taskPrice').value = task.price != null ? task.price : '';
  autoHours = null;
  syncPlanMax();
  syncChips();
  syncPriceField();
  $('taskFormTitle').textContent = 'Изменить задачу';
  $('taskSubmit').textContent = 'Сохранить изменения';
  $('taskCancel').classList.remove('hidden');
  clearErrors($('taskForm'), 'taskError');
  $('taskCard').scrollIntoView({ behavior: 'smooth', block: 'center' });
  render();
}

async function toggleDone(id) {
  const task = tasks.find((t) => t.id === id);
  if (!task || busy.has(id)) return;             // двойной клик не пишет task_done дважды
  busy.add(id);
  const next = !task.done;
  try {
    const { data, error } = await sb.from('tasks').update({ done: next }).eq('id', id).select().single();
    if (error) throw error;
    tasks = tasks.map((t) => (t.id === id ? data : t));
    logEvent(next ? 'task_done' : 'task_updated', { task_id: id, done: next }, !!task.is_demo);
    render();
  } catch (error) {
    toast('Не удалось отметить задачу. Проверьте связь.', 'err');
    logEvent('save_failed', { what: 'task_done', message: String(error.message || error) });
  } finally {
    busy.delete(id);
  }
}

/** Перенести задачу на другой день (из подсказки при перегрузе или из «Не сделано»). */
async function moveTask(id, to, reason) {
  const task = tasks.find((t) => t.id === id);
  if (!task || busy.has(id) || to === task.plan_date) return;
  // последняя линия защиты: все кнопки и перетаскивание и так предлагают только подходящие дни
  if (to > task.deadline) { toast('Позже срока сдачи переносить нельзя — сначала поменяйте срок через ✎.', 'err'); return; }
  if (to < iso(new Date())) { toast('В прошлое переносить нельзя.', 'err'); return; }
  if (!navigator.onLine) { toast('Нет интернета — перенести не получится.', 'err'); return; }
  const from = task.plan_date;                  // запоминаем до запроса: объект задачи потом заменится
  busy.add(id);
  try {
    const { data, error } = await sb.from('tasks').update({ plan_date: to }).eq('id', id).select().single();
    if (error) throw error;
    tasks = tasks.map((t) => (t.id === id ? data : t));
    movePickId = null;
    logEvent('task_moved', { task_id: id, from, to, reason }, !!task.is_demo);
    toast(`Задача «${task.title}» перенесена на ${humanDate(to)}`, 'ok');
    render();
  } catch (error) {
    toast('Не удалось перенести задачу. Проверьте связь.', 'err');
    logEvent('save_failed', { what: 'task_move', message: String(error.message || error) });
  } finally {
    busy.delete(id);
  }
}

/**
 * Удаление задачи — сразу, без «Вы уверены?», но с кнопкой «Отменить» в тосте (6 секунд).
 * Так быстрее, а от случайного нажатия защищает не вопрос, а возможность вернуть.
 * Возврат — та же строка целиком (тот же id), поэтому задача встаёт на место как была.
 */
async function deleteTask(id) {
  const task = tasks.find((t) => t.id === id);
  if (!task || busy.has(id)) return;             // «✕» нажали дважды
  if (!navigator.onLine) { toast('Нет интернета — удалить не получится.', 'err'); return; }
  busy.add(id);
  try {
    const { error } = await sb.from('tasks').delete().eq('id', id);
    if (error) throw error;
    tasks = tasks.filter((t) => t.id !== id);
    logEvent('task_deleted', { task_id: id }, !!task.is_demo);
    if (editingId === id) resetTaskForm();
    else render();
    toast(`Задача «${task.title}» удалена`, 'ok', { label: 'Отменить', run: () => restoreTask(task) });
  } catch (error) {
    toast('Не удалось удалить задачу. Проверьте связь.', 'err');
    logEvent('save_failed', { what: 'task_delete', message: String(error.message || error) });
  } finally {
    busy.delete(id);
  }
}

/** «Отменить» после удаления: вставляем удалённую строку обратно. */
async function restoreTask(task) {
  if (!navigator.onLine) { toast('Нет интернета — вернуть задачу не получится.', 'err'); return; }
  try {
    const { data, error } = await sb.from('tasks').insert({ ...task }).select().single();
    if (error) throw error;
    tasks.push(data);
    logEvent('task_restored', { task_id: data.id }, !!data.is_demo);
    toast('Задача возвращена', 'ok');
    render();
  } catch (error) {
    // например, её работу успели удалить — тогда вернуть задачу некуда
    toast('Не удалось вернуть задачу.', 'err');
    logEvent('save_failed', { what: 'task_restore', message: String(error.message || error) });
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

/**
 * Подсказка для перегруженного дня: какую задачу и на какой день перенести.
 * Правила:
 *  - переносим только невыполненную задачу этого дня;
 *  - новый день — не раньше сегодняшнего и не позже срока сдачи задачи
 *    (иначе нарушим правило «день работы ≤ срок сдачи»);
 *  - на новом дне после переноса должно быть не больше DAY_LIMIT часов.
 * Из подходящих вариантов выбираем по очереди: тот, что снимает перегруз целиком;
 * день без конфликта дедлайнов (в день двух сдач лишняя работа ни к чему); ближайший по дате;
 * тот, где после переноса останется меньше часов; более ранний.
 * Возвращает { task, to, after } или null, если перенести некуда.
 */
function suggestMove(dayIso, todayIso = iso(new Date())) {
  const load = loadOfDay(dayIso);
  if (load <= DAY_LIMIT) return null;
  const first = maxIso(todayIso, iso(addDays(fromIso(dayIso), -7)));
  let best = null;
  tasks.filter((t) => t.plan_date === dayIso && !t.done).forEach((t) => {
    const h = Number(t.hours);
    const last = minIso(t.deadline, iso(addDays(fromIso(maxIso(dayIso, todayIso)), 14)));
    for (let d = fromIso(first); iso(d) <= last; d = addDays(d, 1)) {
      const to = iso(d);
      if (to === dayIso) continue;
      const after = loadOfDay(to) + h;
      if (after > DAY_LIMIT) continue;
      const option = {
        task: t, to, after,
        resolves: load - h <= DAY_LIMIT,
        calm: deadlineJobsOfDay(to).length < 2,
        dist: Math.abs(daysBetween(dayIso, to)),
      };
      if (!best || betterMove(option, best)) best = option;
    }
  });
  return best && { task: best.task, to: best.to, after: best.after };
}

function betterMove(a, b) {
  if (a.resolves !== b.resolves) return a.resolves;
  if (a.calm !== b.calm) return a.calm;
  if (a.dist !== b.dist) return a.dist < b.dist;
  if (a.after !== b.after) return a.after < b.after;
  return a.to < b.to;
}

/** Можно ли перенести задачу на этот день: не в прошлое, не позже срока и не туда же. */
function canDropOn(id, dayIso, todayIso = iso(new Date())) {
  const t = tasks.find((x) => x.id === id);
  return !!t && dayIso !== t.plan_date && dayIso >= todayIso && dayIso <= t.deadline;
}

/** «Перенести на…»: 7 дней начиная с сегодня (или с начала показанной недели, если она впереди). */
function movePicker(t, todayIso = iso(new Date())) {
  const start = fromIso(maxIso(todayIso, iso(weekStart)));
  const days = Array.from({ length: 7 }, (_, i) => iso(addDays(start, i)));
  const okDays = days.filter((d) => canDropOn(t.id, d, todayIso));
  return `<div class="picker" role="group" aria-label="Перенести на другой день">
    <div class="picker-title">Перенести на:</div>
    <div class="picker-days">${days.map((d) => {
      const load = loadOfDay(d);
      const label = `${shortDate(d)}<span class="muted"> · ${load ? fmtHours(load) : 'свободно'}</span>`;
      if (okDays.includes(d)) return `<button class="chip" data-move="${t.id}" data-to="${d}" data-reason="picker">${label}</button>`;
      const why = d === t.plan_date ? 'задача уже в этом дне' : 'позже срока сдачи';
      return `<button class="chip" disabled title="${why}">${label}</button>`;
    }).join('')}</div>
    ${okDays.length ? '' : '<p class="small">Подходящих дней нет: срок сдачи раньше. Поменяйте срок через ✎.</p>'}
    <button class="btn small ghost" data-cancel-pick="1">Отмена</button>
  </div>`;
}

/* Перетаскивание мышью: подсвечиваем дни, куда можно, и гасим те, куда нельзя. */
function startDrag(id) {
  dragId = id;
  document.querySelectorAll('.day[data-day]').forEach((d) => {
    const ok = canDropOn(id, d.dataset.day);
    d.classList.toggle('drop-ok', ok);
    d.classList.toggle('drop-no', !ok);
  });
}

function endDrag() {
  dragId = null;
  document.querySelectorAll('.day[data-day]').forEach((d) => d.classList.remove('drop-ok', 'drop-no', 'drop-hover'));
}

/** Невыполненные задачи с прошедших дней — их легко потерять, листая неделю вперёд. */
function overdueTasks(todayIso = iso(new Date())) {
  return tasks
    .filter((t) => !t.done && t.plan_date < todayIso)
    .sort((a, b) => a.deadline.localeCompare(b.deadline) || a.plan_date.localeCompare(b.plan_date));
}

/** Карточка задачи внутри дня. Кнопки — значки с подписью для экранного диктора;
    на узких экранах (одна-две колонки) рядом со значком видна и подпись. */
function taskItem(t, dayIso) {
  const job = jobById(t.job_id);
  const title = esc(t.title);
  const dueHere = t.deadline === dayIso;
  const priced = isProjectJob(job) && Number(t.price) > 0;
  const tagsHtml = (dueHere ? '<span class="tag deadline" title="Срок сдачи — в этот день">день сдачи</span>' : '')
    + (priced ? `<span class="tag money" title="Оплата за задачу и сколько выходит за час работы">${fmtMoney(t.price)}`
      + ` · ${fmtMoney(Number(t.price) / Number(t.hours))}/ч</span>` : '')
    + (t.is_demo ? '<span class="tag demo">демо</span>' : '');
  return `<li class="task ${t.done ? 'done' : ''} ${editingId === t.id ? 'editing' : ''}"
              draggable="true" data-task="${t.id}" style="border-left-color:${esc(jobColor(job))}">
    <div class="task-title">${title}</div>
    <div class="task-job">${esc(jobName(job))}</div>
    <div class="task-meta">${fmtHours(t.hours)} · срок ${shortDate(t.deadline)}</div>
    ${tagsHtml ? `<div class="task-tags">${tagsHtml}</div>` : ''}
    <div class="task-actions">
      <button class="btn small icon ${t.done ? '' : 'ok'}" data-done="${t.id}"
              title="${t.done ? 'Вернуть в работу' : 'Отметить выполненной'}"
              aria-label="${t.done ? 'Вернуть в работу' : 'Отметить выполненной'}: ${title}">${t.done ? '↺' : '✓'}<span class="lbl"> ${t.done ? 'Вернуть' : 'Выполнено'}</span></button>
      <button class="btn small ghost icon move-btn" data-move-pick="${t.id}" title="Перенести на другой день"
              aria-label="Перенести на другой день: ${title}" aria-expanded="${movePickId === t.id}">⇄<span class="lbl"> Перенести</span></button>
      <button class="btn small ghost icon" data-edit="${t.id}" title="Изменить"
              aria-label="Изменить: ${title}">✎<span class="lbl"> Изменить</span></button>
      <button class="btn small ghost danger icon" data-del="${t.id}" title="Удалить (можно отменить)"
              aria-label="Удалить: ${title}">✕<span class="lbl"> Удалить</span></button>
    </div>
    ${movePickId === t.id ? movePicker(t) : ''}
  </li>`;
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
      .filter((t) => t.plan_date === dayIso && (!jobFilter || t.job_id === jobFilter))
      .sort((a, b) => Number(a.done) - Number(b.done) || a.deadline.localeCompare(b.deadline));

    const tags = [
      overload ? `<span class="tag overload" title="Больше ${DAY_LIMIT} часов работы в один день">перегруз</span>` : '',
      conflict ? `<span class="tag conflict" title="В этот день сдавать работу ${deadlineJobs.length} разным работодателям">конфликт дедлайнов</span>` : '',
    ].join('');

    // Полоска загрузки дня, поделённая по цветам работ: видно не только «9,5 ч», но и чьи это часы.
    // Шкала — DAY_LIMIT, а при перегрузе — весь день; красная черта отмечает границу DAY_LIMIT.
    let loadBar = '';
    if (hours) {
      const scale = Math.max(hours, DAY_LIMIT);
      const byJob = new Map();
      tasks.filter((t) => t.plan_date === dayIso && !t.done)
        .forEach((t) => byJob.set(t.job_id, (byJob.get(t.job_id) || 0) + Number(t.hours)));
      const segments = [...byJob].map(([jobId, h]) => {
        const job = jobById(jobId);
        return `<span style="width:${((h / scale) * 100).toFixed(2)}%;background:${esc(jobColor(job))}"
                      title="${esc(jobName(job))}: ${fmtHours(h)}"></span>`;
      }).join('');
      const limit = overload ? `<i class="limit" style="left:${((DAY_LIMIT / scale) * 100).toFixed(2)}%"></i>` : '';
      loadBar = `<div class="load ${overload ? 'over' : ''}" title="${fmtHours(hours)} из ${DAY_LIMIT} ч">${segments}${limit}</div>`;
    }

    // При конфликте объясняем, ЧТО сдавать: часть этих задач делается в другие дни,
    // и без списка непонятно, откуда взялась метка.
    const due = conflict
      ? `<div class="due"><b>Сдать в этот день:</b><ul>${tasks
          .filter((t) => t.deadline === dayIso && !t.done)
          .map((t) => {
            const job = jobById(t.job_id);
            const when = t.plan_date === dayIso ? '' : ` <span class="muted">(делаю ${shortDate(t.plan_date)})</span>`;
            return `<li><span class="dot" style="background:${esc(jobColor(job))}"></span><b>${esc(jobName(job))}</b>: ${esc(t.title)}${when}</li>`;
          }).join('')}</ul></div>`
      : '';

    let hint = '';
    if (overload) {
      const move = suggestMove(dayIso, todayIso);
      const extra = `<b>Перебор ${fmtHours(hours - DAY_LIMIT)}.</b>`;
      hint = move
        ? `<div class="hint">${extra} Можно перенести «${esc(move.task.title)}» (${fmtHours(move.task.hours)})
             на ${shortDate(move.to)} — там будет ${fmtHours(move.after)}.
             <button class="btn small" data-move="${move.task.id}" data-to="${move.to}"
                     data-reason="overload_hint">Перенести</button></div>`
        : `<div class="hint">${extra} До сроков нет дня, куда это влезет: договоритесь о переносе срока
             или отдайте часть работы.</div>`;
    }

    return `<article class="day ${dayIso === todayIso ? 'today' : ''} ${overload ? 'overload' : ''} ${dayIso < todayIso ? 'past' : ''}" data-day="${dayIso}">
      ${dayIso >= todayIso ? `<button class="btn ghost day-add" data-add-day="${dayIso}" title="Добавить задачу на этот день"
          aria-label="Добавить задачу на ${WEEKDAYS[i]}, ${humanDate(dayIso)}">+</button>` : ''}
      <div class="day-head">
        <span class="day-name">${cap(WEEKDAYS[i])}, ${d.getDate()} ${MONTHS[d.getMonth()]}</span>
        <span class="day-hours">${hours ? fmtHours(hours) : 'свободно'}${doneHours ? ` · сделано ${fmtHours(doneHours)}` : ''}</span>
      </div>
      ${loadBar}
      ${tags ? `<div class="tags">${tags}</div>` : ''}
      ${due}${hint}
      <ul class="tasks">${dayTasks.map((t) => taskItem(t, dayIso)).join('')
        || `<li class="empty-day">${jobFilter ? 'Задач этой работы нет' : 'Задач нет'}</li>`}</ul>
    </article>`;
  }).join('');

  // плашка фильтра по работе
  const bar = $('filterBar');
  const fj = jobFilter ? jobById(jobFilter) : null;
  bar.classList.toggle('hidden', !fj);
  if (fj) {
    const total = days.reduce((s, d) => s + loadOfDay(iso(d)), 0);
    const mine = weekHoursOfJob(fj.id);
    bar.innerHTML = `<span class="dot" style="background:${esc(fj.color)}"></span>
      <span>Показана только «${esc(fj.name)}»: ${fmtHours(mine)} из ${fmtHours(total)} на этой неделе${total ? ` (${Math.round((mine / total) * 100)}%)` : ''}.
      Метки перегруза и конфликтов считаются по всем работам.</span>
      <button class="btn small ghost" data-filter-job="${fj.id}">Показать все</button>`;
  } else bar.innerHTML = '';
}

/** Блок «Не сделано в прошлые дни» над неделей. Пустой — скрыт. */
function renderBacklog() {
  const todayIso = iso(new Date());
  const list = overdueTasks(todayIso);
  const box = $('backlog');
  box.classList.toggle('hidden', !list.length);
  if (!list.length) { box.innerHTML = ''; return; }

  const late = list.filter((t) => t.deadline < todayIso).length;
  const shown = list.slice(0, 6);
  box.innerHTML = `
    <h2>Не сделано в прошлые дни: ${list.length}</h2>
    <p class="muted small">Эти задачи остались на прошедших днях и не отмечены выполненными.
      ${late ? `У ${late} ${plural(late, 'задачи', 'задач', 'задач')} уже прошёл срок сдачи — поменяйте срок или договоритесь о переносе.` : ''}</p>
    <ul class="backlog-list">${shown.map((t) => {
      const job = jobById(t.job_id);
      const isLate = t.deadline < todayIso;
      return `<li class="task" style="border-left-color:${esc(jobColor(job))}">
        <div class="task-title">${esc(t.title)}</div>
        <div class="task-meta">${esc(jobName(job))} · план был ${shortDate(t.plan_date)} · срок ${shortDate(t.deadline)}</div>
        ${isLate || t.is_demo ? `<div class="task-tags">${isLate ? '<span class="tag late">срок прошёл</span>' : ''}${t.is_demo ? '<span class="tag demo">демо</span>' : ''}</div>` : ''}
        <div class="task-actions">
          ${isLate ? '' : `<button class="btn small primary" data-move="${t.id}" data-to="${todayIso}" data-reason="backlog_today">На сегодня</button>`}
          <button class="btn small" data-done="${t.id}">Выполнено</button>
          <button class="btn small ghost" data-edit="${t.id}">Изменить</button>
        </div>
      </li>`;
    }).join('')}</ul>
    ${list.length > shown.length ? `<p class="muted small">И ещё ${list.length - shown.length} — листайте неделю назад.</p>` : ''}`;
}

function renderSummary() {
  const days = Array.from({ length: 7 }, (_, i) => iso(addDays(weekStart, i)));
  const weekTasks = tasks.filter((t) => days.includes(t.plan_date));
  const hours = weekTasks.filter((t) => !t.done).reduce((s, t) => s + Number(t.hours), 0);
  const overloaded = days.filter((d) => loadOfDay(d) > DAY_LIMIT).length;
  const conflicts = days.filter((d) => deadlineJobsOfDay(d).length >= 2).length;
  const doneCount = weekTasks.filter((t) => t.done).length;

  $('summary').innerHTML = `
    <div class="stat"><span class="muted small">Осталось работы на неделе</span><b>${fmtHours(hours)}</b></div>
    <div class="stat ${overloaded ? 'alert' : ''}"><span class="muted small">Перегруженных дней (> ${DAY_LIMIT} ч)</span><b>${overloaded}</b></div>
    <div class="stat ${conflicts ? 'alert' : ''}"><span class="muted small">Конфликтов дедлайнов</span><b>${conflicts}</b></div>
    <div class="stat"><span class="muted small">Выполнено задач</span><b>${doneCount} из ${weekTasks.length}</b></div>`;
}

function render() {
  if (jobFilter && !jobById(jobFilter)) jobFilter = null;      // работу удалили — фильтр снимаем
  if (editingJobId && !jobById(editingJobId)) editingJobId = null;
  renderJobs();
  renderSummary();
  renderBacklog();
  renderWeek();
  renderQuickPreview();
}

/* ========================== 8. Демо-данные ========================== */

/**
 * Создаёт 3 работы и 9 задач с пометкой is_demo = true.
 * Специально закладываем один перегруженный день (> 8 ч),
 * один день с дедлайнами от двух разных работ
 * и одну вчерашнюю невыполненную задачу (для блока «Не сделано в прошлые дни»).
 */
async function seedDemo() {
  const btn = $('seedDemo');
  if (btn.disabled) return;
  if (jobs.some((j) => j.is_demo)) {
    toast('Демо уже заполнено. Чтобы создать заново, сначала нажмите «Удалить демо».');
    return;
  }
  if (!navigator.onLine) { toast('Нет интернета — демо не создать.', 'err'); return; }
  btn.disabled = true;
  const label = btn.textContent;
  btn.textContent = 'Создаём…';

  // Демо кладём на неделю вперёд: на эту, если сегодня понедельник, иначе на следующую.
  // Иначе к середине недели половина демо-задач оказывалась бы в прошлом.
  const today = new Date();
  const thisMonday = mondayOf(today);
  const mon = iso(thisMonday) === iso(today) ? thisMonday : addDays(thisMonday, 7);
  const D = (n) => iso(addDays(mon, n));
  const YESTERDAY = iso(addDays(today, -1));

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
      // вчерашняя невыполненная задача — попадает в блок «Не сделано в прошлые дни»
      { job_id: extra.id, title: 'Демо: отправить счёт', plan_date: YESTERDAY, deadline: D(1), hours: 1 },
    ].map((t) => ({ ...t, is_demo: true, user_id: user.id, client_request_id: newRequestId() }));

    const { error: tasksError } = await sb.from('tasks').insert(demoTasks);
    if (tasksError) throw tasksError;

    // Оплата в демо — отдельным шагом, ошибки не мешают: если в базе ещё нет колонок
    // (не выполнены блоки 1а/1б), демо всё равно создаётся, просто без денег.
    const demoPrice = { 'Демо: расшифровать интервью': 3000, 'Демо: разобрать заявки': 2000 };
    await Promise.all([
      sb.from('jobs').update({ pay_type: 'month', pay_amount: 60000 }).eq('id', studio.id),
      sb.from('jobs').update({ pay_type: 'hour', pay_amount: 1500 }).eq('id', client.id),
      sb.from('jobs').update({ pay_type: 'project', pay_amount: 2500 }).eq('id', extra.id),
      ...demoTasks.filter((x) => demoPrice[x.title]).map((x) => sb.from('tasks')
        .update({ price: demoPrice[x.title] }).eq('client_request_id', x.client_request_id)),
    ]).catch(() => {});

    logEvent('demo_seeded', { jobs: 3, tasks: demoTasks.length }, true);
    weekStart = mon;                         // сразу показываем неделю с демо
    await loadAll();
    toast(`Демо на неделю ${humanDate(D(0))} — ${humanDate(D(6))}: 3 работы, ${demoTasks.length} задач`, 'ok');
  } catch (error) {
    toast('Не удалось создать демо-данные.', 'err');
    logEvent('save_failed', { what: 'demo_seed', message: String(error.message || error) }, true);
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

async function clearDemo() {
  const btn = $('clearDemo');
  if (btn.disabled) return;
  if (!jobs.some((j) => j.is_demo) && !tasks.some((t) => t.is_demo)) {
    toast('Демо-данных нет — удалять нечего.');
    return;
  }
  btn.disabled = true;
  try {
    const t = await sb.from('tasks').delete().eq('is_demo', true);
    if (t.error) throw t.error;
    const j = await sb.from('jobs').delete().eq('is_demo', true);
    if (j.error) throw j.error;
    logEvent('demo_cleared', {}, true);
    toast('Демо-данные удалены', 'ok');
    await loadAll();
  } catch (error) {
    toast('Не удалось удалить демо-данные.', 'err');
    logEvent('save_failed', { what: 'demo_clear', message: String(error.message || error) }, true);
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
  $('quickForm').addEventListener('submit', submitQuick);
  $('quickLine').addEventListener('input', renderQuickPreview);
  $('jobsList').addEventListener('submit', (event) => {
    const form = event.target.closest('[data-job-form]');
    if (!form) return;
    event.preventDefault();
    saveJob(form.dataset.jobForm, form);
  });

  // перетаскивание задач между днями (мышью; на телефоне — кнопка «Перенести на…»)
  const week = $('week');
  // dragstart слушаем на всём приложении: тащить можно и из блока «Не сделано в прошлые дни»
  $('appView').addEventListener('dragstart', (event) => {
    const li = event.target.closest('.task[data-task]');
    if (!li) return;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', li.dataset.task);
    startDrag(li.dataset.task);
  });
  week.addEventListener('dragover', (event) => {
    const day = event.target.closest('.day[data-day]');
    if (!day || !dragId || !canDropOn(dragId, day.dataset.day)) return;
    event.preventDefault();                        // разрешаем бросить сюда
    event.dataTransfer.dropEffect = 'move';
    day.classList.add('drop-hover');
  });
  week.addEventListener('dragleave', (event) => {
    const day = event.target.closest('.day[data-day]');
    if (day && !day.contains(event.relatedTarget)) day.classList.remove('drop-hover');
  });
  week.addEventListener('drop', (event) => {
    const day = event.target.closest('.day[data-day]');
    const id = dragId;
    endDrag();
    if (!day || !id || !canDropOn(id, day.dataset.day)) return;
    event.preventDefault();
    moveTask(id, day.dataset.day, 'drag');
  });
  $('appView').addEventListener('dragend', endDrag);
  $('taskCancel').addEventListener('click', resetTaskForm);
  $('taskDeadline').addEventListener('change', () => { syncPlanMax(); syncChips(); });
  $('taskPlan').addEventListener('change', syncChips);
  $('taskHours').addEventListener('input', syncChips);
  $('taskJob').addEventListener('change', () => { fillHours(); syncPriceField(); });
  $('taskPrice').addEventListener('input', syncPriceField);
  $('toast').addEventListener('click', (event) => {
    if (event.target.closest('[data-toast-action]')) runToastAction();
  });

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
    if (d.when) pickDate(d.dateFor, d.when);
    else if (d.hours) pickHours(d.hours);
    else if (d.price) pickPrice(d.price);
    else if (d.addDay) addOnDay(d.addDay);
    else if (d.done) toggleDone(d.done);
    else if (d.move) moveTask(d.move, d.to, d.reason || 'manual');
    else if (d.edit) startEdit(d.edit);
    else if (d.del) deleteTask(d.del);
    else if (d.movePick) { movePickId = movePickId === d.movePick ? null : d.movePick; pendingDelete = null; render(); }
    else if (d.cancelPick) { movePickId = null; render(); }
    else if (d.filterJob) { jobFilter = jobFilter === d.filterJob ? null : d.filterJob; render(); }
    else if (d.editJob) startEditJob(d.editJob);
    else if (d.cancelJobEdit) { editingJobId = null; render(); }
    else if (d.delJob) { pendingDelete = `job:${d.delJob}`; render(); }
    else if (d.delJobYes) deleteJob(d.delJobYes);
    else if (d.cancelDel) { pendingDelete = null; render(); }
  });

  // Esc закрывает подтверждение удаления, а если его нет — выходит из правки задачи
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (pendingDelete) { pendingDelete = null; render(); }
    else if (movePickId) { movePickId = null; render(); }
    else if (editingJobId) { editingJobId = null; render(); }
    else if (editingId) resetTaskForm();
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
      onSignedIn(session);               // повторный вызов для той же сессии ничего не делает
    } else if (event === 'SIGNED_OUT') {
      onSignedOut();
    }
  });

  const { data } = await sb.auth.getSession();
  if (data.session) await onSignedIn(data.session);
  else onSignedOut();
}

document.addEventListener('DOMContentLoaded', start);
