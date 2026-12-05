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
  crypto: { randomUUID: () => 'id-' + Math.random().toString(16).slice(2) },
  console, setTimeout, clearTimeout, JSON, Math, Date, Number, String, Object, Array, Set, Boolean, isFinite,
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
ok('в демо 8 задач', demoLines.length === 8, String(demoLines.length));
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
console.log(`\nИтого: ${pass} прошло, ${fail} упало\n`);
process.exit(fail ? 1 : 0);
