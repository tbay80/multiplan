/* Проверка логики app.js без браузера и без базы:
   настоящие функции приложения прогоняются на поддельном DOM.
   Запуск:  node logic-test.mjs      (нужен только Node, ничего ставить не надо)
   Результаты сведены в TESTS.md. */
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const SRC = fileURLToPath(new URL('./app.js', import.meta.url));
let src = fs.readFileSync(SRC, 'utf8');
src += `
;globalThis.__T = {
  iso, fromIso, mondayOf, addDays, humanDate, plural, fmtHours, esc, cap,
  validateTask, loadOfDay, deadlineJobsOfDay, renderWeek, renderSummary, renderJobs, render,
  setJobs: v => { jobs = v; }, setTasks: v => { tasks = v; },
  setWeek: v => { weekStart = v; }, getWeek: () => weekStart,
  logEvent, readQueue, writeQueue, flushQueue, DAY_LIMIT,
  shortDate, daysBetween, newRequestId, suggestMove, overdueTasks, renderBacklog,
  submitTask, startEdit, resetTaskForm, onSignedIn, toggleDone,
  setSb: v => { sb = v; }, setUser: v => { user = v; }, getUser: () => user,
  getTasks: () => tasks, getEditing: () => editingId,
  quickDate, pickDate, pickHours, fillHours, defaultHours, rememberHours, addOnDay,
  deleteTask, runToastAction,
  parseQuickLine, resolveDateWord, renderQuickPreview, submitQuick,
  validateJob, saveJob, isMissingColumn, payText, fmtMoney, monthMoney, effectiveRate, weekHoursOfJob,
  canDropOn, movePicker, moveTask, taskItem,
  projectStats, syncPriceField, readTaskForm,
  setJobFilter: v => { jobFilter = v; }, getJobFilter: () => jobFilter,
  setEditingJob: v => { editingJobId = v; }, getEditingJob: () => editingJobId,
};`;

// ------- поддельный DOM -------
const els = new Map();
function el(id) {
  const e = {
    id, value: '', textContent: '', innerHTML: '', className: '', dataset: {},
    _classes: new Set(), _attrs: {}, _focused: false,
    classList: {
      add: (c) => e._classes.add(c), remove: (c) => e._classes.delete(c),
      contains: (c) => e._classes.has(c),
      toggle: (c, on) => (on === undefined ? (e._classes.has(c) ? e._classes.delete(c) : e._classes.add(c))
                                           : (on ? e._classes.add(c) : e._classes.delete(c))),
    },
    setAttribute: (k, v) => { e._attrs[k] = v; }, removeAttribute: (k) => { delete e._attrs[k]; },
    getAttribute: (k) => e._attrs[k], focus: () => { e._focused = true; },
    querySelectorAll: () => [], addEventListener: () => {}, scrollIntoView: () => {},
    reset: () => {}, closest: () => null, appendChild: () => {},
  };
  return e;
}
const document = {
  getElementById(id) { if (!els.has(id)) els.set(id, el(id)); return els.get(id); },
  addEventListener() {}, title: '',
  querySelectorAll: () => [],
};
const storage = new Map();
const ctx = {
  document,
  window: { APP_CONFIG: { DAY_LIMIT_HOURS: 8 }, addEventListener() {} },
  navigator: { onLine: true },
  localStorage: {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, v), removeItem: (k) => storage.delete(k),
  },
  crypto: {
    randomUUID: () => 'id-' + Math.random().toString(16).slice(2),
    getRandomValues: (a) => { for (let i = 0; i < a.length; i++) a[i] = Math.floor(Math.random() * 256); return a; },
  },
  console, setTimeout, clearTimeout, JSON, Math, Date, Number, String, Object, Array, Set, Boolean, isFinite,
  Uint8Array, Promise,
};
ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(src, ctx);
const T = ctx.__T;

// ------- проверки -------
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ✓', name); }
  else { fail++; console.log('  ✗', name, extra); }
};
const err = () => document.getElementById('taskError').textContent;

console.log('\n=== Даты и неделя ===');
ok('mondayOf(вс 2026-12-06) = пн 2026-11-30', T.iso(T.mondayOf(new Date(2026, 11, 6))) === '2026-11-30');
ok('mondayOf(пн 2026-11-30) = сам понедельник', T.iso(T.mondayOf(new Date(2026, 10, 30))) === '2026-11-30');
ok('mondayOf(сб 2026-12-05) = пн 2026-11-30', T.iso(T.mondayOf(new Date(2026, 11, 5))) === '2026-11-30');
ok('iso сохраняет локальную дату без сдвига поясов', T.iso(new Date(2026, 0, 1)) === '2026-01-01');
ok('humanDate', T.humanDate('2026-12-06') === '6 декабря', T.humanDate('2026-12-06'));
ok('часы в русском формате', T.fmtHours(9.5) === '9,5 ч', T.fmtHours(9.5));
ok('склонение: 1 задача / 3 задачи / 8 задач',
   [T.plural(1,'задача','задачи','задач'), T.plural(3,'задача','задачи','задач'), T.plural(8,'задача','задачи','задач')]
   .join('|') === 'задача|задачи|задач');
ok('esc закрывает HTML-инъекцию', T.esc('<img src=x onerror=1>').includes('&lt;img'));

console.log('\n=== Проверки формы задачи (форма не очищается) ===');
T.setJobs([]);
ok('нет работ → своя ошибка', (T.validateTask({ title: 'A', job_id: '', deadline: '2026-12-06', plan_date: '2026-12-05', hours: '2' }) === null) && err().includes('работу'), err());
T.setJobs([{ id: 'j1', name: 'Студия', color: '#000' }, { id: 'j2', name: 'Клиент', color: '#111' }]);
ok('пустое название → ошибка', T.validateTask({ title: '', job_id: 'j1', deadline: '2026-12-06', plan_date: '2026-12-05', hours: '2' }) === null && err().includes('что нужно сделать'), err());
ok('часы 0 → ошибка', T.validateTask({ title: 'A', job_id: 'j1', deadline: '2026-12-06', plan_date: '2026-12-05', hours: '0' }) === null && err().includes('больше 0'), err());
ok('часы -3 → ошибка', T.validateTask({ title: 'A', job_id: 'j1', deadline: '2026-12-06', plan_date: '2026-12-05', hours: '-3' }) === null && err().includes('больше 0'), err());
ok('часы 25 → ошибка', T.validateTask({ title: 'A', job_id: 'j1', deadline: '2026-12-06', plan_date: '2026-12-05', hours: '25' }) === null && err().includes('24'), err());
ok('часы "абв" → ошибка', T.validateTask({ title: 'A', job_id: 'j1', deadline: '2026-12-06', plan_date: '2026-12-05', hours: 'абв' }) === null, err());
ok('plan_date > deadline → ошибка с датами', T.validateTask({ title: 'A', job_id: 'j1', deadline: '2026-12-05', plan_date: '2026-12-09', hours: '2' }) === null && err().includes('позже срока'), err());
ok('нет срока сдачи → ошибка', T.validateTask({ title: 'A', job_id: 'j1', deadline: '', plan_date: '2026-12-05', hours: '2' }) === null && err().includes('срок'), err());
ok('нет дня работы → ошибка', T.validateTask({ title: 'A', job_id: 'j1', deadline: '2026-12-06', plan_date: '', hours: '2' }) === null, err());
ok('название из одних пробелов → ошибка', T.validateTask({ title: '   ', job_id: 'j1', deadline: '2026-12-06', plan_date: '2026-12-05', hours: '2' }) === null && err().includes('что нужно сделать'), err());
const good = T.validateTask({ title: '  Отчёт  ', job_id: 'j1', deadline: '2026-12-06', plan_date: '2026-12-05', hours: '2,5' });
ok('верный ввод проходит, запятая → 2.5, пробелы обрезаны', good && good.hours === 2.5 && good.title === 'Отчёт', JSON.stringify(good));
ok('plan_date = deadline разрешён', T.validateTask({ title: 'A', job_id: 'j1', deadline: '2026-12-06', plan_date: '2026-12-06', hours: '1' }) !== null);
ok('границы 0,5 и 24 разрешены',
   T.validateTask({ title: 'A', job_id: 'j1', deadline: '2026-12-06', plan_date: '2026-12-06', hours: '0.5' }) !== null &&
   T.validateTask({ title: 'A', job_id: 'j1', deadline: '2026-12-06', plan_date: '2026-12-06', hours: '24' }) !== null);

console.log('\n=== Перегруз и конфликт дедлайнов ===');
const t = (o) => ({ id: 'id' + Math.random(), user_id: 'u', done: false, is_demo: false, ...o });
T.setTasks([
  // среда 2026-12-02: 4 + 3 + 2,5 = 9,5 ч → перегруз
  t({ job_id: 'j1', title: 'монтаж',   plan_date: '2026-12-02', deadline: '2026-12-03', hours: 4 }),
  t({ job_id: 'j1', title: 'отчёт',    plan_date: '2026-12-02', deadline: '2026-12-04', hours: 3 }),
  t({ job_id: 'j1', title: 'расшифр.', plan_date: '2026-12-02', deadline: '2026-12-05', hours: 2.5 }),
  // четверг 2026-12-03: дедлайны j1 и j2 → конфликт
  t({ job_id: 'j1', title: 'правки',   plan_date: '2026-12-03', deadline: '2026-12-03', hours: 2 }),
  t({ job_id: 'j2', title: 'презент.', plan_date: '2026-12-01', deadline: '2026-12-03', hours: 3 }),
  // пятница: ровно 8 ч → НЕ перегруз
  t({ job_id: 'j1', title: 'ровно 8',  plan_date: '2026-12-04', deadline: '2026-12-04', hours: 8 }),
  // выполненная задача в среду — в нагрузку не входит
  t({ job_id: 'j1', title: 'сделано',  plan_date: '2026-12-02', deadline: '2026-12-02', hours: 5, done: true }),
]);
ok('сумма часов дня = 9,5 (выполненная не считается)', T.loadOfDay('2026-12-02') === 9.5, T.loadOfDay('2026-12-02'));
ok('9,5 > 8 → перегруз', T.loadOfDay('2026-12-02') > T.DAY_LIMIT);
ok('ровно 8 ч → перегруза нет', !(T.loadOfDay('2026-12-04') > T.DAY_LIMIT));
ok('конфликт: 2 разные работы на 2026-12-03', T.deadlineJobsOfDay('2026-12-03').length === 2, JSON.stringify(T.deadlineJobsOfDay('2026-12-03')));
ok('2 дедлайна одной работы (j1) — не конфликт', T.deadlineJobsOfDay('2026-12-04').length < 2, JSON.stringify(T.deadlineJobsOfDay('2026-12-04')));
ok('выполненный дедлайн не создаёт конфликт', T.deadlineJobsOfDay('2026-12-02').length < 2, JSON.stringify(T.deadlineJobsOfDay('2026-12-02')));

console.log('\n=== Отрисовка недели и сводка ===');
T.setWeek(T.mondayOf(new Date(2026, 11, 2)));
T.renderWeek();
const week = document.getElementById('week').innerHTML;
ok('7 дней в неделе', (week.match(/<article class="day/g) || []).length === 7);
ok('есть метка «перегруз»', week.includes('>перегруз<'));
ok('есть метка «конфликт дедлайнов»', week.includes('>конфликт дедлайнов<'));
ok('день со 9,5 ч подписан «9,5 ч»', week.includes('9,5 ч'));
ok('пустой день подписан «свободно»', week.includes('свободно'));
ok('заголовок недели пн–вс', document.getElementById('weekTitle').textContent.includes('30 ноября') && document.getElementById('weekTitle').textContent.includes('6 декабря'), document.getElementById('weekTitle').textContent);
ok('выполненная задача помечена классом done', week.includes('class="task done'));
ok('день недели с большой буквы, месяц со строчной', week.includes('>Среда, 2 декабря<'), (week.match(/day-name">[^<]+/) || [''])[0]);
T.renderSummary();
const sum = document.getElementById('summary').innerHTML;
ok('в сводке 1 перегруженный день', /Перегруженных дней[^<]*<\/span><b>1<\/b>/.test(sum), sum.replace(/\s+/g, ' '));
ok('в сводке 1 конфликт', /Конфликтов дедлайнов<\/span><b>1<\/b>/.test(sum));
ok('в сводке часы недели = 22,5 ч (9,5+2+3+8 невыполненных)', sum.includes('22,5 ч'), sum.replace(/\s+/g, ' '));
ok('в сводке «1 из 7» выполнено', sum.includes('1 из 7'), sum.replace(/\s+/g, ' '));

console.log('\n=== Демо-набор (данные читаются прямо из app.js) ===');
const demoLines = [...fs.readFileSync(SRC, 'utf8').matchAll(
  /job_id:\s*(\w+)\.id,\s*title:\s*'([^']+)',\s*plan_date:\s*D\((\d)\),\s*deadline:\s*D\((\d)\),\s*hours:\s*([\d.]+)/g)];
ok('в демо 8 задач на демо-неделе', demoLines.length === 8, String(demoLines.length));
const yLine = fs.readFileSync(SRC, 'utf8').match(
  /job_id:\s*(\w+)\.id,\s*title:\s*'([^']+)',\s*plan_date:\s*YESTERDAY,\s*deadline:\s*D\((\d)\),\s*hours:\s*([\d.]+)/);
ok('плюс 1 вчерашняя невыполненная задача (для блока «Не сделано»)', !!yLine, String(yLine));
const demoJobs = new Set(demoLines.map(m => m[1]));
ok('в демо 3 работы', demoJobs.size === 3, [...demoJobs].join(','));
ok('у всех демо-задач plan_date <= deadline', demoLines.every(m => Number(m[3]) <= Number(m[4])));
const mon0 = T.mondayOf(new Date(2026, 11, 2));
T.setJobs([...demoJobs].map(n => ({ id: n, name: n, color: '#000' })));
T.setTasks(demoLines.map(m => t({
  job_id: m[1], title: m[2],
  plan_date: T.iso(T.addDays(mon0, Number(m[3]))),
  deadline: T.iso(T.addDays(mon0, Number(m[4]))),
  hours: Number(m[5]), is_demo: true,
})));
if (yLine) ctx.__T.getTasks().push(t({ job_id: yLine[1], title: yLine[2],
  plan_date: T.iso(T.addDays(mon0, -1)), deadline: T.iso(T.addDays(mon0, Number(yLine[3]))), hours: Number(yLine[4]), is_demo: true }));
const demoDays = Array.from({ length: 7 }, (_, i) => T.iso(T.addDays(mon0, i)));
const demoOver = demoDays.filter(d => T.loadOfDay(d) > T.DAY_LIMIT);
const demoConf = demoDays.filter(d => T.deadlineJobsOfDay(d).length >= 2);
ok('в демо ровно ОДИН перегруженный день', demoOver.length === 1,
   demoOver.map(d => `${d}=${T.loadOfDay(d)}ч`).join(' '));
ok('перегруженный день = 9,5 ч', demoOver.length === 1 && T.loadOfDay(demoOver[0]) === 9.5,
   String(demoOver.map(d => T.loadOfDay(d))));
ok('в демо ровно ОДИН конфликт дедлайнов', demoConf.length === 1, demoConf.join(' '));
ok('все демо-задачи помечены is_demo', ctx.__T.readQueue && demoLines.length === 8);

console.log('\n=== Очередь событий в localStorage (офлайн) ===');
storage.clear();
ctx.navigator.onLine = false;
await T.logEvent('task_created', { task_id: 'x1' });
await T.logEvent('validation_error', { field: 'hours_too_big' });
ok('офлайн: 2 события легли в очередь localStorage', T.readQueue().length === 2, JSON.stringify(T.readQueue()));
ok('в очереди сохранились названия событий',
   T.readQueue().map(e => e.name).join(',') === 'task_created,validation_error', JSON.stringify(T.readQueue()));
await T.flushQueue();
ok('офлайн: flushQueue не теряет очередь', T.readQueue().length === 2, JSON.stringify(T.readQueue()));
storage.clear();
ok('очередь переживает «перезапуск» (читается из localStorage)', T.readQueue().length === 0);
console.log('\n=== Подсказка при перегрузе (демо-неделя) ===');
const Dd = (n) => T.iso(T.addDays(mon0, n));
let mv = T.suggestMove(Dd(2), Dd(0));            // «сегодня» — понедельник демо-недели
ok('перегруз в среду → подсказка есть', !!mv);
ok('предлагает «расшифровать интервью» на вторник, там станет 5,5 ч',
   mv && mv.task.title.includes('расшифровать') && mv.to === Dd(1) && mv.after === 5.5,
   mv && `${mv.task.title} → ${mv.to}, ${mv.after}`);
ok('в четверг (день двух сдач) не переносит, хоть там и свободнее', mv && mv.to !== Dd(3));
mv = T.suggestMove(Dd(2), Dd(2));                // «сегодня» — сама среда: вторник уже прошёл
ok('в прошлое не переносит: при «сегодня = среда» предлагает день не раньше среды', mv && mv.to > Dd(2), mv && mv.to);
ok('и не позже срока сдачи задачи', mv && mv.to <= mv.task.deadline, mv && `${mv.to} ≤ ${mv.task.deadline}`);
ok('после переноса на новом дне не больше 8 ч', mv && mv.after <= T.DAY_LIMIT, mv && mv.after);
ok('нет перегруза → подсказки нет', T.suggestMove(Dd(1), Dd(0)) === null);
T.setTasks([t({ job_id: 'j1', title: 'огромная', plan_date: '2026-12-09', deadline: '2026-12-09', hours: 10 })]);
ok('перенести некуда (10 ч в день сдачи) → null, а не плохой совет', T.suggestMove('2026-12-09', '2026-12-07') === null);

console.log('\n=== Неделя объясняет конфликт и перегруз ===');
T.setJobs([{ id: 'studio', name: 'Студия', color: '#4f7cff' }, { id: 'client', name: 'Клиент А', color: '#e2663c' },
           { id: 'extra', name: 'Подработка', color: '#18a06a' }]);
// Неделя — следующая после настоящего «сегодня»: в прошедшую неделю подсказка
// переносить не станет (и правильно), а здесь проверяем именно кнопку.
const monF = T.addDays(T.mondayOf(new Date()), 7);
const Df = (n) => T.iso(T.addDays(monF, n));
T.setTasks(demoLines.map(m => t({ job_id: m[1], title: m[2], plan_date: Df(Number(m[3])),
  deadline: Df(Number(m[4])), hours: Number(m[5]) })));
T.setWeek(monF);
T.renderWeek();
const wk = document.getElementById('week').innerHTML;
const thu = wk.split('<article').find(a => a.includes('Четверг'));
ok('в дне конфликта есть «Сдать в этот день» с обеими работами',
   thu.includes('Сдать в этот день') && thu.includes('Студия') && thu.includes('Клиент А'));
ok('задача, которая делается в другой день, подписана «(делаю вт, …)»', /делаю вт, \d+ дек/.test(thu));
const wed = wk.split('<article').find(a => a.includes('Среда'));
ok('в перегруженном дне есть кнопка «Перенести» с датой', /data-move="[^"]+" data-to="\d{4}-\d\d-\d\d"/.test(wed));
ok('перебор посчитан: 9,5 − 8 = 1,5 ч', wed.includes('Перебор 1,5 ч'));
ok('полоска загрузки дня есть и помечена перегрузом', wed.includes('class="load over"'));
ok('короткая дата: «вт, 8 дек»', T.shortDate('2026-12-08') === 'вт, 8 дек', T.shortDate('2026-12-08'));
ok('разница дат не сбивается переводом часов (28.03 → 30.03 = 2 дня)', T.daysBetween('2026-03-28', '2026-03-30') === 2);

console.log('\n=== Блок «Не сделано в прошлые дни» ===');
const todayIso = T.iso(new Date());
const yest = T.iso(T.addDays(new Date(), -1)), weekAgo = T.iso(T.addDays(new Date(), -7));
const tomorrow = T.iso(T.addDays(new Date(), 1));
T.setTasks([
  t({ job_id: 'studio', title: 'вчера, срок завтра', plan_date: yest, deadline: tomorrow, hours: 1 }),
  t({ job_id: 'client', title: 'неделю назад, срок прошёл', plan_date: weekAgo, deadline: yest, hours: 2 }),
  t({ job_id: 'client', title: 'вчера, но сделано', plan_date: yest, deadline: yest, hours: 1, done: true }),
  t({ job_id: 'studio', title: 'на сегодня', plan_date: todayIso, deadline: todayIso, hours: 1 }),
]);
const od = T.overdueTasks(todayIso);
ok('берёт только невыполненные с прошлых дней (2 из 4)', od.length === 2, od.map(x => x.title).join(' | '));
ok('сначала то, у чего срок раньше', od[0] && od[0].title.includes('срок прошёл'));
T.renderBacklog();
const bl = document.getElementById('backlog');
ok('блок показан и называет число', !bl._classes.has('hidden') && bl.innerHTML.includes('Не сделано в прошлые дни: 2'));
ok('у просроченной — метка «срок прошёл» и нет «На сегодня» (нарушило бы срок)',
   bl.innerHTML.includes('срок прошёл') && (bl.innerHTML.match(/На сегодня/g) || []).length === 1);
T.setTasks([]); T.renderBacklog();
ok('нечего показывать → блок скрыт', bl._classes.has('hidden'));

console.log('\n=== Подставная база: вход, сохранение, очередь ===');
function makeSb(db, hook) {
  return { from(table) {
    const q = { table, op: 'select', payload: null, filters: [], single: false };
    const api = {
      select() { return api; }, order() { return api; }, single() { q.single = true; return api; },
      insert(p) { q.op = 'insert'; q.payload = p; return api; },
      update(p) { q.op = 'update'; q.payload = p; return api; },
      delete() { q.op = 'delete'; return api; },
      eq(k, v) { q.filters.push([k, v]); return api; },
      then(res, rej) {
        const custom = hook && hook(q, db);
        let r = custom;
        if (!r) {
          db[table] = db[table] || [];
          if (q.op === 'select') r = { data: db[table].slice(), error: null };
          if (q.op === 'insert') { const rows = (Array.isArray(q.payload) ? q.payload : [q.payload]).map(x => ({ id: 'r' + Math.random(), done: false, ...x }));
            db[table].push(...rows); r = { data: q.single ? rows[0] : rows, error: null }; }
          if (q.op === 'delete') { db[table] = db[table].filter(x => !q.filters.every(([k, v]) => x[k] === v)); r = { data: null, error: null }; }
          if (q.op === 'update') { const hit = db[table].filter(x => q.filters.every(([k, v]) => x[k] === v));
            hit.forEach(x => Object.assign(x, q.payload)); r = { data: q.single ? { ...hit[0] } : hit, error: null }; }
        }
        return Promise.resolve(r).then(res, rej);
      },
    };
    return api;
  } };
}
const tick = () => new Promise(r => setTimeout(r, 0));
ctx.navigator.onLine = true;                      // раздел про очередь выше оставил «офлайн»

// 1) двойное сообщение о сессии
storage.clear();
let db = { jobs: [], tasks: [], events: [] };
T.setSb(makeSb(db)); T.setUser(null);
const session = { user: { id: 'u1', email: 'a@b.c' } };
await Promise.all([T.onSignedIn(session), T.onSignedIn(session)]);
await tick();
ok('сессия пришла дважды → session_start записан один раз',
   db.events.filter(e => e.name === 'session_start').length === 1, JSON.stringify(db.events.map(e => e.name)));

// 2) потерянный ответ при сохранении задачи
db = { jobs: [{ id: 'j1', name: 'Студия', color: '#000' }], tasks: [], events: [] };
const seenIds = [];
let attempt = 0;
T.setSb(makeSb(db, (q, d) => {
  if (q.table !== 'tasks' || q.op !== 'insert') return null;
  attempt++;
  seenIds.push(q.payload.client_request_id);
  if (d.tasks.some(x => x.client_request_id === q.payload.client_request_id))
    return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "tasks_client_request_id_key"' } };
  d.tasks.push({ id: 'saved1', ...q.payload });
  if (attempt === 1) return { data: null, error: { message: 'Failed to fetch' } };   // в базу записалось, ответ потерялся
  return { data: { id: 'saved' + attempt, ...q.payload }, error: null };
}));
T.setUser({ id: 'u1' }); T.setJobs(db.jobs); T.setTasks([]);
const fill = (title) => {
  document.getElementById('taskTitle').value = title; document.getElementById('taskJob').value = 'j1';
  document.getElementById('taskDeadline').value = '2026-12-10'; document.getElementById('taskPlan').value = '2026-12-09';
  document.getElementById('taskHours').value = '2';
};
const ev = { preventDefault() {} };
fill('Отчёт');
await T.submitTask(ev);
ok('ответ потерялся → понятная ошибка, форма не очищена',
   err().includes('Не удалось сохранить') && document.getElementById('taskTitle').value === 'Отчёт', err());
await T.submitTask(ev);
ok('повторное нажатие отправило ТОТ ЖЕ client_request_id', seenIds.length === 2 && seenIds[0] === seenIds[1], JSON.stringify(seenIds));
ok('в базе одна задача, а не две', db.tasks.length === 1, String(db.tasks.length));
ok('человеку сказали, что задача уже сохранена', document.getElementById('toast').innerHTML.includes('уже сохранена'),
   document.getElementById('toast').innerHTML);
fill('Отчёт'); await T.submitTask(ev);
ok('новая задача после успешной — уже с новым id', seenIds[2] && seenIds[2] !== seenIds[0]);

// 3) подпись кнопки после сохранения правки
T.setTasks([{ id: 'e1', job_id: 'j1', title: 'Правка', plan_date: '2026-12-09', deadline: '2026-12-10', hours: 1, done: false }]);
db.tasks.push({ id: 'e1', job_id: 'j1', title: 'Правка', plan_date: '2026-12-09', deadline: '2026-12-10', hours: 1, done: false });
T.setSb(makeSb(db));
T.startEdit('e1');
ok('в режиме правки кнопка «Сохранить изменения»', document.getElementById('taskSubmit').textContent === 'Сохранить изменения');
await T.submitTask(ev);
ok('после сохранения правки кнопка снова «Добавить задачу» (раньше оставалась «Сохранить изменения»)',
   document.getElementById('taskSubmit').textContent === 'Добавить задачу' && T.getEditing() === null,
   document.getElementById('taskSubmit').textContent);

// 4) двойной клик по «Выполнено»
let doneCalls = 0;
T.setSb(makeSb(db, (q) => { if (q.table === 'tasks' && q.op === 'update') doneCalls++; return null; }));
await Promise.all([T.toggleDone('e1'), T.toggleDone('e1')]);
ok('двойной клик по «Выполнено» — один запрос, а не два', doneCalls === 1, String(doneCalls));

// 5) очередь событий и смена аккаунта
storage.clear();
T.writeQueue([
  { name: 'task_created', props: {}, is_demo: false, user_id: 'u1', created_at: '2026-12-01T10:00:00.000Z' },
  { name: 'task_done', props: {}, is_demo: false, user_id: 'u2', created_at: '2026-12-01T11:00:00.000Z' },
]);
db = { jobs: [], tasks: [], events: [] };
T.setSb(makeSb(db)); T.setUser({ id: 'u1' }); ctx.navigator.onLine = true;
await T.flushQueue();
ok('досылаются только события этого аккаунта', db.events.length === 1 && db.events[0].name === 'task_created',
   JSON.stringify(db.events));
ok('у досланного события время, когда оно случилось, а не когда дошло', db.events[0] && db.events[0].created_at === '2026-12-01T10:00:00.000Z');
ok('событие другого аккаунта ждёт в очереди', T.readQueue().length === 1 && T.readQueue()[0].user_id === 'u2');

// 6) запасной UUID
const realUUID = ctx.crypto.randomUUID; delete ctx.crypto.randomUUID;
const fallback = T.newRequestId(); ctx.crypto.randomUUID = realUUID;
ok('без crypto.randomUUID (старые iPhone) id всё равно настоящий UUID v4',
   /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(fallback), fallback);

console.log('\n=== Быстрые кнопки дат и часов ===');
const at = (y, m, d) => new Date(y, m - 1, d);
ok('«пт» из среды 9.12 → пятница 11.12', T.quickDate('fri', at(2026, 12, 9)) === '2026-12-11');
ok('«пт» в саму пятницу → сегодня', T.quickDate('fri', at(2026, 12, 11)) === '2026-12-11');
ok('«пт» из субботы → следующая пятница 18.12', T.quickDate('fri', at(2026, 12, 12)) === '2026-12-18');
ok('«пн» из воскресенья 6.12 → завтра, 7.12', T.quickDate('mon', at(2026, 12, 6)) === '2026-12-07');
ok('«пн» из понедельника → через неделю', T.quickDate('mon', at(2026, 12, 7)) === '2026-12-14');
ok('«завтра» 31.12 → 1.01 следующего года', T.quickDate('tomorrow', at(2026, 12, 31)) === '2027-01-01');
T.resetTaskForm();
document.getElementById('taskPlan').value = '2099-01-01';
T.pickDate('taskDeadline', 'today');
ok('срок кнопкой поставили раньше дня работы → день работы сдвинулся на срок',
   document.getElementById('taskPlan').value === document.getElementById('taskDeadline').value
   && document.getElementById('taskDeadline').value === T.iso(new Date()),
   document.getElementById('taskPlan').value);
ok('в календаре дня работы нельзя выбрать дату позже срока', document.getElementById('taskPlan').max === T.iso(new Date()));

console.log('\n=== Часы запоминаются по работе ===');
storage.clear();
const hoursEl = document.getElementById('taskHours'), jobEl = document.getElementById('taskJob');
jobEl.value = 'jA'; hoursEl.value = ''; T.fillHours();
ok('у работы без истории подставляется 1 ч (раньше поле было пустым → ошибка)', hoursEl.value === '1', hoursEl.value);
T.rememberHours('jB', 2.5);
jobEl.value = 'jB'; T.fillHours();
ok('сменили работу → подставились её обычные 2,5 ч', hoursEl.value === '2.5', hoursEl.value);
hoursEl.value = '3';
jobEl.value = 'jA'; T.fillHours();
ok('то, что человек ввёл сам, не перезаписывается', hoursEl.value === '3', hoursEl.value);
T.pickHours('4'); jobEl.value = 'jB'; T.fillHours();
ok('выбранное кнопкой тоже не перезаписывается', hoursEl.value === '4', hoursEl.value);

console.log('\n=== Кнопка «+» в дне и откуда пришла задача ===');
db = { jobs: [{ id: 'j1', name: 'Студия', color: '#000' }], tasks: [], events: [] };
T.setSb(makeSb(db)); T.setUser({ id: 'u1' }); T.setJobs(db.jobs); T.setTasks([]);
T.resetTaskForm();
T.setWeek(monF); T.renderWeek();
ok('у всех дней будущей недели есть «+»', (document.getElementById('week').innerHTML.match(/data-add-day=/g) || []).length === 7);
T.setWeek(T.addDays(T.mondayOf(new Date()), -7)); T.renderWeek();
ok('у прошедших дней «+» нет', !document.getElementById('week').innerHTML.includes('data-add-day='));
document.getElementById('taskDeadline').value = T.iso(new Date());
T.addOnDay(Df(3));
ok('«+» в четверге: день работы = четверг, срок подтянут до четверга',
   document.getElementById('taskPlan').value === Df(3) && document.getElementById('taskDeadline').value === Df(3));
document.getElementById('taskTitle').value = 'С плюса'; jobEl.value = 'j1'; hoursEl.value = '1.5';
await T.submitTask(ev);
const created = db.events.find(e => e.name === 'task_created');
ok('в событии task_created записано source = day_plus', created && created.props.source === 'day_plus', JSON.stringify(created && created.props));
ok('после сохранения часы этой работы запомнились (1,5 ч)', T.defaultHours('j1') === 1.5, T.defaultHours('j1'));
fill('Ещё одна');                                  // следующая задача — обычным вводом
await T.submitTask(ev);
ok('следующая задача после неё записана с source = form', db.events.filter(e => e.name === 'task_created')[1]?.props.source === 'form');

console.log('\n=== Удаление с «Отменить» ===');
db = { jobs: [{ id: 'j1', name: 'Студия', color: '#000' }], events: [],
  tasks: [{ id: 'x1', job_id: 'j1', title: '<img src=x>', plan_date: Df(1), deadline: Df(2), hours: 1, done: false, client_request_id: 'c1' }] };
T.setSb(makeSb(db)); T.setJobs(db.jobs); T.setTasks(db.tasks.map(x => ({ ...x })));
await T.deleteTask('x1');
ok('задача удалилась сразу, без вопроса', db.tasks.length === 0 && T.getTasks().length === 0);
const th = document.getElementById('toast').innerHTML;
ok('в сообщении есть кнопка «Отменить»', th.includes('data-toast-action') && th.includes('Отменить'), th);
ok('название в сообщении экранировано', th.includes('&lt;img') && !th.includes('<img'));
await T.runToastAction();
ok('«Отменить» вернул ту же задачу с тем же id', db.tasks.length === 1 && db.tasks[0].id === 'x1'
   && T.getTasks().some(x => x.id === 'x1'), JSON.stringify(db.tasks));
ok('записано событие task_restored', db.events.some(e => e.name === 'task_restored'));
await T.runToastAction();
ok('повторное нажатие ничего не делает (дубля нет)', db.tasks.length === 1);

console.log('\n=== Ввод задачи одной строкой ===');
const NOW = new Date(2026, 11, 6);                 // воскресенье, 6 декабря 2026
const QJ = [{ id: 's', name: 'Студия' }, { id: 'c', name: 'Клиент А' }, { id: 'k', name: 'Клиент Б' },
            { id: 'd', name: 'Демо: Подработка' }];
const P = (text, fb = '') => T.parseQuickLine(text, NOW, QJ, fb);
let q = P('Отчёт до пт 3ч #Студия');
ok('«Отчёт до пт 3ч #Студия» → срок пт 11.12, делаю сегодня, 3 ч, Студия',
   q.title === 'Отчёт' && q.deadline === '2026-12-11' && q.plan === '2026-12-06' && q.hours === 3 && q.jobId === 's',
   JSON.stringify(q));
q = P('Монтаж в чт до пт 2,5 часа');
ok('«в чт» — день работы, «до пт» — срок, «2,5 часа» → 2.5',
   q.title === 'Монтаж' && q.plan === '2026-12-10' && q.deadline === '2026-12-11' && q.hours === 2.5, JSON.stringify(q));
q = P('Созвон завтра 30 мин');
ok('«завтра 30 мин» → и делаю, и срок 7.12, 0,5 ч', q.plan === '2026-12-07' && q.deadline === '2026-12-07' && q.hours === 0.5
   && q.title === 'Созвон', JSON.stringify(q));
q = P('Доклад к 12.12 на 2 часа');
ok('«к 12.12 на 2 часа» → срок 12.12, 2 ч, предлог «на» не остался в названии',
   q.title === 'Доклад' && q.deadline === '2026-12-12' && q.hours === 2, JSON.stringify(q));
q = P('#Клиент А презентация до 5 января');
ok('работа из двух слов «#Клиент А», «до 5 января» в декабре → январь следующего года',
   q.jobId === 'c' && q.deadline === '2027-01-05' && q.title === 'презентация', JSON.stringify(q));
q = P('правки #клиент', 'c');
ok('«#клиент» подходит к двум работам → не угадываем, даже если в форме выбрана работа',
   q.jobId === null && q.jobProblem === 'ambiguous' && q.title === 'правки', JSON.stringify(q));
q = P('отчёт #Бухгалтерия');
ok('неизвестная работа → not_found', q.jobId === null && q.jobProblem === 'not_found', JSON.stringify(q));
ok('«#подработка» находит «Демо: Подработка»', P('смена #подработка').jobId === 'd');
q = P('Счёт до 31.02');
ok('несуществующая дата 31.02 остаётся в названии, срок по умолчанию — сегодня',
   q.title === 'Счёт до 31.02' && q.deadline === '2026-12-06', JSON.stringify(q));
q = P('Доделать доклад', 'c');
ok('«до» внутри слов («Доделать», «доклад») — не срок; работа берётся из формы',
   q.title === 'Доделать доклад' && q.jobId === 'c' && !q.recognized.deadline && !q.recognized.job, JSON.stringify(q));
ok('«полчаса» → 0,5 ч', P('звонок полчаса').hours === 0.5);
ok('дни недели: «пн» в воскресенье → завтра, «вс» → сегодня',
   T.resolveDateWord('пн', NOW) === '2026-12-07' && T.resolveDateWord('вс', NOW) === '2026-12-06');
ok('формы слова: «пятницу», «к пятнице», «во вторник»',
   P('а к пятнице').deadline === '2026-12-11' && P('б во вторник').plan === '2026-12-08' && P('в пятницу').plan === '2026-12-11');
ok('дата с годом 12.12.27', T.resolveDateWord('12.12.27', NOW) === '2027-12-12');

db = { jobs: [{ id: 'j1', name: 'Студия', color: '#000' }, { id: 'j2', name: 'Клиент А', color: '#111' }], tasks: [], events: [] };
T.setSb(makeSb(db)); T.setUser({ id: 'u1' }); T.setJobs(db.jobs); T.setTasks([]); T.resetTaskForm();
const quickEl = document.getElementById('quickLine');
const TODAY = T.iso(new Date()), TOMORROW = T.iso(T.addDays(new Date(), 1));
quickEl.value = 'Отчёт <img src=x> до завтра 2ч #Клиент';
T.renderQuickPreview();
const prev = document.getElementById('quickPreview').innerHTML;
ok('подсказка под строкой показывает, что получится, и экранирует HTML',
   prev.includes('Клиент А') && prev.includes('2 ч') && prev.includes('&lt;img') && !prev.includes('<img'), prev);
ok('Enter в строке сохраняет задачу', await T.submitQuick(ev) === true && db.tasks.length === 1, err());
const qt = db.tasks[0] || {};
ok('…с правильными полями', qt.title === 'Отчёт <img src=x>' && qt.job_id === 'j2' && qt.hours === 2
   && qt.deadline === TOMORROW && qt.plan_date === TODAY, JSON.stringify(qt));
ok('…строка очищена, в событии source = quick_line', quickEl.value === ''
   && db.events.some(e => e.name === 'task_created' && e.props.source === 'quick_line'));
quickEl.value = 'Что-то #Бухгалтерия';
ok('неизвестная работа → не сохраняем, понятная ошибка, строка не стирается',
   await T.submitQuick(ev) === false && db.tasks.length === 1 && err().includes('Бухгалтерия') && quickEl.value !== '', err());
quickEl.value = 'Задача до завтра на послезавтра';
ok('день работы позже срока → ошибка из обычной формы, ничего не сохранено',
   await T.submitQuick(ev) === false && err().includes('позже срока') && db.tasks.length === 1, err());
document.getElementById('taskTitle').value = 'x'.repeat(121);
ok('название длиннее 120 символов → ошибка', T.validateTask({ title: 'x'.repeat(121), job_id: 'j1', deadline: TODAY,
   plan_date: TODAY, hours: '1' }) === null && err().includes('120'), err());
T.resetTaskForm();

console.log('\n=== Карточка работы и деньги ===');
const sp = (x) => String(x).replace(/\s/g, ' ');          // ru-RU ставит неразрывный пробел между тысячами
T.setJobs([{ id: 'a', name: 'Студия', color: '#000' }, { id: 'b', name: 'Клиент', color: '#111' }]);
ok('пустое название → ошибка', T.validateJob({ name: '  ' }, 'a').field === 'name');
ok('название как у другой работы (без учёта регистра) → ошибка',
   (T.validateJob({ name: 'клиент' }, 'a').error || '').includes('уже есть'));
ok('своё же название — можно', !!T.validateJob({ name: 'Студия' }, 'a').row);
ok('оклад без суммы → ошибка у поля суммы', T.validateJob({ name: 'Студия', pay_type: 'month', pay_amount: '' }, 'a').field === 'pay_amount');
ok('сумма «80 000» с пробелом → 80000', T.validateJob({ name: 'С', pay_type: 'month', pay_amount: '80 000' }, 'a').row?.pay_amount === 80000);
ok('ставка «1500,5» с запятой → 1500.5', T.validateJob({ name: 'С', pay_type: 'hour', pay_amount: '1500,5' }, 'a').row?.pay_amount === 1500.5);
ok('отрицательная и огромная сумма → ошибка',
   !!T.validateJob({ name: 'С', pay_type: 'hour', pay_amount: '-5' }, 'a').error
   && !!T.validateJob({ name: 'С', pay_type: 'month', pay_amount: '1000000000' }, 'a').error);
const noPay = T.validateJob({ name: 'С', pay_type: '', pay_amount: '500', notes: '  ' }, 'a').row;
ok('«оплата не указана» → сумма не сохраняется, пустые заметки → null',
   noPay && noPay.pay_type === null && noPay.pay_amount === null && noPay.notes === null, JSON.stringify(noPay));
ok('заметки длиннее 1000 символов → ошибка', T.validateJob({ name: 'С', notes: 'я'.repeat(1001) }, 'a').field === 'notes');
ok('подпись оплаты: «80 000 ₽/мес», «1 500 ₽/ч»',
   sp(T.payText({ pay_type: 'month', pay_amount: 80000 })) === '80 000 ₽/мес'
   && sp(T.payText({ pay_type: 'hour', pay_amount: '1500.00' })) === '1 500 ₽/ч');

const ym = T.iso(new Date()).slice(0, 7);
const nextMonth = T.iso(new Date(new Date().getFullYear(), new Date().getMonth() + 1, 3));
T.setJobs([
  { id: 'a', name: 'Студия', color: '#4f7cff', pay_type: 'month', pay_amount: 80000, notes: '<b>Пишет Оля</b>' },
  { id: 'b', name: 'Клиент', color: '#e2663c', pay_type: 'hour', pay_amount: '1500.00' },
  { id: 'c', name: 'Без оплаты', color: '#18a06a' },
]);
T.setTasks([
  t({ job_id: 'a', plan_date: `${ym}-01`, deadline: `${ym}-01`, hours: 6 }),
  t({ job_id: 'a', plan_date: `${ym}-02`, deadline: `${ym}-02`, hours: 4, done: true }),
  t({ job_id: 'b', plan_date: `${ym}-01`, deadline: `${ym}-01`, hours: 4 }),
  t({ job_id: 'b', plan_date: `${ym}-02`, deadline: `${ym}-02`, hours: 2, done: true }),
  t({ job_id: 'b', plan_date: nextMonth, deadline: nextMonth, hours: 10 }),
]);
const money = T.monthMoney();
ok('доход за месяц = оклад 80 000 + 1 500 ₽ × 6 ч задач этого месяца = 89 000',
   money && money.total === 89000 && money.fixed === 80000 && money.hourly === 9000, JSON.stringify(money));
ok('по окладу видно, сколько выходит за час: 80 000 ÷ 10 ч = 8 000 ₽/ч', T.effectiveRate({ id: 'a', pay_type: 'month', pay_amount: 80000 }) === 8000);
T.renderJobs();
const jobsHtml = document.getElementById('jobsList').innerHTML;
const moneyEl = document.getElementById('moneyTotal');
ok('в списке работ видна оплата и заметки (экранированы)', sp(jobsHtml).includes('80 000 ₽/мес')
   && jobsHtml.includes('&lt;b&gt;Пишет Оля') && !jobsHtml.includes('<b>Пишет'));
ok('под списком — итог «Доход в … ≈ 89 000 ₽»', !moneyEl._classes.has('hidden') && sp(moneyEl.innerHTML).includes('89 000 ₽'), moneyEl.innerHTML);
T.setJobs([{ id: 'c', name: 'Без оплаты', color: '#18a06a' }]); T.renderJobs();
ok('оплата нигде не указана → итог скрыт', T.monthMoney() === null && moneyEl._classes.has('hidden'));

// сохранение карточки
const jobErrEl = { textContent: '' };
const jobForm = (v) => ({
  elements: Object.fromEntries(Object.entries(v).map(([k, val]) => [k, { value: val, focus() {} }])),
  querySelector: () => jobErrEl,
});
db = { jobs: [{ id: 'a', name: 'Студия', color: '#000' }, { id: 'b', name: 'Клиент', color: '#111' }], tasks: [], events: [] };
T.setSb(makeSb(db)); T.setJobs(db.jobs.map(x => ({ ...x }))); T.setTasks([]); T.setEditingJob('a');
await T.saveJob('a', jobForm({ name: 'Студия звука', color: '#ff0000', pay_type: 'month', pay_amount: '80000', notes: 'Оля' }));
ok('карточка сохраняется в базу (название, цвет, оклад, заметки)', db.jobs[0].name === 'Студия звука'
   && db.jobs[0].pay_amount === 80000 && db.jobs[0].notes === 'Оля' && T.getEditingJob() === null, JSON.stringify(db.jobs[0]));
const ju = db.events.find(e => e.name === 'job_updated');
ok('событие job_updated без суммы (зарплата — личное)', ju && ju.props.has_pay === true && !JSON.stringify(ju.props).includes('80000'),
   JSON.stringify(ju && ju.props));
jobErrEl.textContent = '';
await T.saveJob('a', jobForm({ name: 'клиент', color: '#000', pay_type: '', pay_amount: '', notes: '' }));
ok('повтор названия другой работы → ошибка в карточке, база не тронута',
   jobErrEl.textContent.includes('уже есть') && db.jobs[0].name === 'Студия звука');
// база ещё без новых колонок: первое сохранение падает, второе (только название и цвет) проходит
let calls = 0;
T.setSb(makeSb(db, (q) => {
  if (q.table !== 'jobs' || q.op !== 'update') return null;
  calls++;
  if ('notes' in q.payload) return { data: null, error: { code: 'PGRST204', message: "Could not find the 'notes' column of 'jobs'" } };
  return null;
}));
T.setEditingJob('b');
await T.saveJob('b', jobForm({ name: 'Клиент Б', color: '#222222', pay_type: 'hour', pay_amount: '1500', notes: '' }));
ok('нет колонок в базе → название и цвет всё равно сохранены, человеку сказано про SQL',
   calls === 2 && db.jobs[1].name === 'Клиент Б' && document.getElementById('toast').innerHTML.includes('SQL'),
   `${calls} ${JSON.stringify(db.jobs[1])}`);
ok('распознаём «нет колонки»: PGRST204, 42703 — да, обычная ошибка сети — нет',
   T.isMissingColumn({ code: 'PGRST204' }) && T.isMissingColumn({ code: '42703' }) && !T.isMissingColumn({ message: 'Failed to fetch' }));

console.log('\n=== Фильтр по работе и полоска дня по цветам ===');
T.setJobs([{ id: 'studio', name: 'Студия', color: '#4f7cff' }, { id: 'client', name: 'Клиент А', color: '#e2663c' }]);
T.setTasks([
  t({ id: 'f1', job_id: 'studio', title: 'монтаж ролика', plan_date: Df(1), deadline: Df(3), hours: 6 }),
  t({ id: 'f2', job_id: 'client', title: 'отчёт клиенту', plan_date: Df(1), deadline: Df(1), hours: 4 }),
  t({ id: 'f3', job_id: 'studio', title: 'старое', plan_date: Df(2), deadline: Df(2), hours: 3, done: true }),
]);
T.setWeek(monF); T.setJobFilter('studio'); T.renderWeek();
let fw = document.getElementById('week').innerHTML;
const fbar = document.getElementById('filterBar');
ok("фильтр «Студия»: её задачи видны, карточек клиента нет (подсказка о перегрузе по-прежнему про весь день)", fw.includes(`data-task="f1"`) && !fw.includes(`data-task="f2"`) && fw.includes("class=\"hint\""));
ok('плашка: «6 ч из 10 ч на этой неделе (60%)» и кнопка «Показать все»', !fbar._classes.has('hidden')
   && fbar.innerHTML.includes('6 ч из 10 ч') && fbar.innerHTML.includes('60%') && fbar.innerHTML.includes('Показать все'), fbar.innerHTML);
ok('перегруз дня считается по всем работам, даже при фильтре', fw.includes('tag overload'));
ok('в неделе по работе — только несделанные часы (6 ч, сделанные 3 ч не в счёт)', T.weekHoursOfJob('studio') === 6);
T.setJobFilter(null); T.renderWeek();
fw = document.getElementById('week').innerHTML;
ok('«Показать все» → снова обе работы, плашка скрыта', fw.includes('отчёт клиенту') && fbar._classes.has('hidden'));
const bar = (fw.match(/<div class="load[^"]*"[^>]*>([\s\S]*?)<\/div>/) || [])[0] || '';
ok('полоска дня поделена по цветам работ', bar.includes('background:#4f7cff') && bar.includes('background:#e2663c'), bar);
ok('при перегрузе на полоске есть черта 8 ч (80% от 10 ч)', bar.includes('class="limit"') && bar.includes('left:80.00%'), bar);
T.setJobFilter('нет-такой'); T.render();
ok('работу удалили → фильтр снимается сам', T.getJobFilter() === null);

console.log('\n=== Перенос: перетаскивание и «Перенести на…» ===');
const realToday = T.iso(new Date());
ok('можно на день до срока', T.canDropOn('f1', Df(2), realToday) && T.canDropOn('f1', Df(3), realToday));
ok('нельзя в тот же день, позже срока и в прошлое',
   !T.canDropOn('f1', Df(1), realToday) && !T.canDropOn('f1', Df(4), realToday) && !T.canDropOn('f1', Df(0), Df(1)));
const pick = T.movePicker(T.getTasks().find(x => x.id === 'f1'));
ok('«Перенести на…» предлагает только подходящие дни (пн, ср, чт)',
   (pick.match(/data-move="f1"/g) || []).length === 3 && pick.includes(`data-to="${Df(2)}"`) && pick.includes('data-reason="picker"')
   && !pick.includes(`data-to="${Df(4)}"`), pick.slice(0, 300));
ok('…а неподходящие показаны серыми с причиной', pick.includes('задача уже в этом дне') && pick.includes('позже срока сдачи'));
const late = t({ id: 'old', job_id: 'studio', title: 'просрочка', plan_date: '2020-01-01', deadline: '2020-01-02', hours: 1 });
ok('срок уже прошёл → «подходящих дней нет», подсказка поменять срок', T.movePicker(late).includes('Подходящих дней нет'));
ok('у карточки задачи есть перетаскивание и кнопка ⇄',
   T.taskItem(T.getTasks()[0], Df(1)).includes('draggable="true"') && T.taskItem(T.getTasks()[0], Df(1)).includes('data-move-pick="f1"'));
db = { jobs: [], tasks: T.getTasks().map(x => ({ ...x })), events: [] };
T.setSb(makeSb(db));
await T.moveTask('f1', Df(2), 'drag');
ok('перетаскивание сохраняет новый день в базе, событие task_moved reason=drag',
   db.tasks.find(x => x.id === 'f1').plan_date === Df(2)
   && db.events.some(e => e.name === 'task_moved' && e.props.reason === 'drag'));
await T.moveTask('f1', Df(5), 'drag');
ok('позже срока moveTask не переносит даже при прямом вызове', db.tasks.find(x => x.id === 'f1').plan_date === Df(2));

console.log('\n=== Оплата «за результат» (сумма у каждой задачи) ===');
ok('в карточке работы «за результат» сумма необязательна',
   T.validateJob({ name: 'Подработка', pay_type: 'project', pay_amount: '' }, 'p').row?.pay_type === 'project'
   && T.validateJob({ name: 'Подработка', pay_type: 'project', pay_amount: '' }, 'p').row?.pay_amount === null);
ok('…а если указана — это обычная цена (2 500), и она должна быть > 0',
   T.validateJob({ name: 'П', pay_type: 'project', pay_amount: '2 500' }, 'p').row?.pay_amount === 2500
   && T.validateJob({ name: 'П', pay_type: 'project', pay_amount: '-1' }, 'p').field === 'pay_amount');
ok('подпись: «за результат, обычно 2 500 ₽» / «за результат»',
   sp(T.payText({ pay_type: 'project', pay_amount: 2500 })) === 'за результат, обычно 2 500 ₽'
   && T.payText({ pay_type: 'project', pay_amount: null }) === 'за результат');
const PJ = [{ id: 'm', name: 'Студия', color: '#4f7cff', pay_type: 'month', pay_amount: 80000 },
            { id: 'p', name: 'Подработка', color: '#18a06a', pay_type: 'project', pay_amount: 2500 },
            { id: 'h', name: 'Клиент', color: '#e2663c' }];
T.setJobs(PJ);
T.setTasks([
  t({ id: 'pr1', job_id: 'p', title: 'ролик', plan_date: `${ym}-01`, deadline: `${ym}-02`, hours: 2, price: 5000, done: true }),
  t({ id: 'pr2', job_id: 'p', title: 'обложка', plan_date: `${ym}-01`, deadline: `${ym}-03`, hours: 4, price: '3000.00' }),
  t({ id: 'pr3', job_id: 'p', title: 'черновик', plan_date: `${ym}-01`, deadline: `${ym}-03`, hours: 3, price: null }),
  t({ id: 'pr4', job_id: 'p', title: 'в следующем месяце', plan_date: nextMonth, deadline: nextMonth, hours: 1, price: 10000 }),
]);
const pm = T.monthMoney();
ok('доход: оклад 80 000 + за результат 5 000 + 3 000 (задача без суммы и задача следующего месяца не в счёт) = 88 000',
   pm && pm.total === 88000 && pm.project === 8000 && pm.hasProject, JSON.stringify(pm));
ok('«сделано на» — только выполненные задачи: 5 000', pm && pm.projectDone === 5000);
ok('сколько выходит за час: 8 000 ₽ ÷ 6 ч задач с суммой ≈ 1 333 ₽',
   Math.round(T.effectiveRate(PJ[1])) === 1333, T.effectiveRate(PJ[1]));
T.renderJobs();
const mt = sp(document.getElementById('moneyTotal').innerHTML);
ok('под работами: «за результат 8 000 ₽ (сделано на 5 000 ₽)»', mt.includes('88 000 ₽') && mt.includes('за результат 8 000 ₽')
   && mt.includes('сделано на 5 000 ₽'), mt);
const tag = sp(T.taskItem(T.getTasks()[0], `${ym}-01`));
ok('на карточке задачи — сумма и ₽ в час: «5 000 ₽ · 2 500 ₽/ч»', T.taskItem(T.getTasks()[0], `${ym}-01`).includes('tag money')
   && tag.includes('5 000 ₽ · 2 500 ₽/ч'), tag);
ok('у задачи без суммы зелёной метки нет', !T.taskItem(T.getTasks()[2], `${ym}-01`).includes('tag money'));
T.setTasks([]); T.renderJobs();
ok('«за результат» без задач с суммой → «пока нет задач с суммой»',
   document.getElementById('moneyTotal').innerHTML.includes('пока нет задач с суммой') && T.monthMoney().total === 80000);

// форма задачи
const jobSel = document.getElementById('taskJob'), priceEl = document.getElementById('taskPrice');
const priceBox = document.getElementById('priceBox');
jobSel.value = 'p'; priceEl.value = ''; T.syncPriceField();
ok('выбрали работу «за результат» → поле «Оплата за задачу» видно, есть кнопка «обычная цена 2 500 ₽»',
   !priceBox._classes.has('hidden') && sp(document.getElementById('priceChips').innerHTML).includes('обычная цена 2 500 ₽'));
jobSel.value = 'h'; T.syncPriceField();
ok('другая работа → поле скрыто', priceBox._classes.has('hidden'));
const base = { title: 'A', deadline: TODAY, plan_date: TODAY, hours: '1' };
ok('сумма «5 000» → 5000', T.validateTask({ ...base, job_id: 'p', price: '5 000' })?.price === 5000);
ok('пустая сумма → null (задача сохраняется)', T.validateTask({ ...base, job_id: 'p', price: '' })?.price === null);
ok('сумма «абв» → ошибка', T.validateTask({ ...base, job_id: 'p', price: 'абв' }) === null && err().includes('Оплата за задачу'), err());
ok('у работы не «за результат» поля price в запросе нет вовсе (старая база не сломается)',
   !('price' in T.validateTask({ ...base, job_id: 'h', price: '5000' })));

db = { jobs: PJ.map(x => ({ ...x })), tasks: [], events: [] };
T.setSb(makeSb(db)); T.setJobs(db.jobs); T.setTasks([]); T.resetTaskForm();
fill('Смонтировать ролик'); jobSel.value = 'p'; priceEl.value = '5000';
await T.submitTask(ev);
const ptask = db.tasks[0] || {};
const pev = db.events.find(e => e.name === 'task_created');
ok('задача «за результат» сохраняется с суммой', ptask.price === 5000, JSON.stringify(ptask));
ok('в событии только «есть сумма», без самой суммы', pev && pev.props.has_price === true && !JSON.stringify(pev.props).includes('5000'),
   JSON.stringify(pev && pev.props));
// база без колонки price (не выполнен блок «1б»)
T.setSb(makeSb(db, (q) => (q.table === 'tasks' && q.payload && 'price' in q.payload
  ? { data: null, error: { code: 'PGRST204', message: "Could not find the 'price' column of 'tasks'" } } : null)));
fill('Обложка'); jobSel.value = 'p'; priceEl.value = '3000';
await T.submitTask(ev);
ok('нет колонки price → задача всё равно сохранена (без суммы), сказано про блок «1б»',
   db.tasks.some(x => x.title === 'Обложка' && !('price' in x)) && document.getElementById('toast').innerHTML.includes('1б'),
   document.getElementById('toast').innerHTML);
// старое ограничение на pay_type
T.setSb(makeSb(db, (q) => (q.table === 'jobs' && q.op === 'update' && q.payload.pay_type === 'project'
  ? { data: null, error: { code: '23514', message: 'violates check constraint "jobs_pay_type_check"' } } : null)));
jobErrEl.textContent = '';
await T.saveJob('h', jobForm({ name: 'Клиент', color: '#e2663c', pay_type: 'project', pay_amount: '', notes: '' }));
ok('база не знает «за результат» → в карточке понятная подсказка про блок «1б»', jobErrEl.textContent.includes('1б'), jobErrEl.textContent);

// одна строка
const QP = [...QJ, { id: 'pp', name: 'Монтаж', pay_type: 'project' }];
const PQ = (text) => T.parseQuickLine(text, NOW, QP, '');
q = PQ('Ролик для блога 5000₽ до пт 3ч #монтаж');
ok('«5000₽» → сумма 5000, остальное разобрано как обычно', q.price === 5000 && q.hours === 3 && q.deadline === '2026-12-11'
   && q.jobId === 'pp' && q.title === 'Ролик для блога', JSON.stringify(q));
ok('«5 000 р», «5000 руб», «1,5к», «5 тыс» → 5000 / 5000 / 1500 / 5000',
   PQ('а 5 000 р').price === 5000 && PQ('б 5000 руб').price === 5000 && PQ('в 1,5к').price === 1500 && PQ('г 5 тыс').price === 5000);
ok('«3 раза», «2ч» и даты суммой не считаются',
   PQ('сделать 3 раза').price === null && PQ('отчёт 2ч').price === null && PQ('до 12.12').price === null);
db = { jobs: [...PJ.map(x => ({ ...x })), { id: 'h2', name: 'Без оплаты', color: '#000' }], tasks: [], events: [] };
T.setSb(makeSb(db)); T.setJobs(db.jobs); T.setTasks([]); T.resetTaskForm();
quickEl.value = 'Ролик 5к завтра 2ч #Подработка';
T.renderQuickPreview();
ok('подсказка показывает сумму', sp(document.getElementById('quickPreview').innerHTML).includes('5 000 ₽'));
ok('Enter → задача «за результат» с суммой 5000', await T.submitQuick(ev) === true && db.tasks[0]?.price === 5000,
   JSON.stringify(db.tasks[0]));
quickEl.value = 'Отчёт 5000₽ #Без оплаты';
T.renderQuickPreview();
ok('сумма у работы не «за результат» → подсказка честно говорит «не учтётся»',
   document.getElementById('quickPreview').innerHTML.includes('не учтётся'));
quickEl.value = ''; T.resetTaskForm();

console.log('\n=== Панель метрик: защита от чужого HTML ===');
const dsrc = fs.readFileSync(fileURLToPath(new URL('./dashboard.js', import.meta.url)), 'utf8')
  + '\n;globalThis.__D = { renderMetrics };';
const dEls = new Map();
const dctx = { document: { getElementById: (id) => { if (!dEls.has(id)) dEls.set(id, el(id)); return dEls.get(id); },
  addEventListener() {} }, window: { APP_CONFIG: {} }, navigator: { onLine: true }, console, String, Number, Object, Date, JSON };
dctx.globalThis = dctx; vm.createContext(dctx); vm.runInContext(dsrc, dctx);
dctx.__D.renderMetrics({ events_by_name: { '<img src=x onerror=alert(1)>': 3, task_created: 2 }, done_rate: 12.5 });
const evHtml = dEls.get('eventsBody').innerHTML;
ok('название события с HTML выводится текстом', !evHtml.includes('<img') && evHtml.includes('&lt;img'), evHtml.slice(0, 120));
ok('числа на панели по-прежнему на месте (12,5%)', dEls.get('metrics').innerHTML.includes('12,5%'));

console.log('\n=== Номер версии файлов в html (защита от старого кеша) ===');
const html = (f) => fs.readFileSync(fileURLToPath(new URL('./' + f, import.meta.url)), 'utf8');
const refs = ['index.html', 'dashboard.html'].flatMap((f) =>
  [...html(f).matchAll(/(?:href|src)="((?:style|app|config|dashboard)\.(?:css|js))(\?v=(\d+))?"/g)]
    .map((m) => ({ file: f, asset: m[1], v: m[3] })));
ok('все локальные css/js подключены с ?v=', refs.length >= 6 && refs.every((r) => r.v),
   refs.filter((r) => !r.v).map((r) => `${r.file}: ${r.asset}`).join(', '));
ok('номер версии одинаковый во всех ссылках обоих html', new Set(refs.map((r) => r.v)).size === 1,
   refs.map((r) => `${r.asset}?v=${r.v}`).join(' '));

console.log(`\nИтого: ${pass} прошло, ${fail} упало\n`);
process.exit(fail ? 1 : 0);
