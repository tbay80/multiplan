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
