/* ===================================================================
   МультиПлан — панель метрик.
   Берёт одну функцию из базы: get_metrics(include_demo).
   Функция security definer и отдаёт ТОЛЬКО агрегаты, поэтому панель
   открывается по ссылке без входа и не раскрывает чужие задачи.
   =================================================================== */

'use strict';

const CFG = window.APP_CONFIG || {};
const $ = (id) => document.getElementById(id);

/* Описание каждой метрики: что измеряет, как считается, откуда данные. */
const METRICS = [
  {
    key: 'active_users_7d',
    label: 'Активные пользователи за 7 дней',
    measures: 'Сколько разных людей вообще заходили в приложение за последнюю неделю.',
    how: 'Считаем разные user_id у событий session_start за последние 7 дней.',
    source: 'events (name = \'session_start\'), событие пишется при каждом входе в приложение.',
  },
  {
    key: 'tasks_created',
    label: 'Создано задач (событий)',
    measures: 'Сколько раз пользователи реально доводили добавление задачи до конца.',
    how: 'Количество событий task_created.',
    source: 'events (name = \'task_created\'), событие пишется только после успешного сохранения в базу.',
  },
  {
    key: 'tasks_in_db',
    label: 'Задач сейчас в базе',
    measures: 'Сколько задач лежит в приложении на этот момент (без удалённых).',
    how: 'Количество строк в таблице tasks.',
    source: 'tasks — сами записи, а не события. Поэтому число меньше «создано задач», если что-то удаляли.',
  },
  {
    key: 'done_rate',
    label: 'Доля выполненных задач',
    measures: 'Доводят ли люди задачи до конца, или приложение превращается в свалку.',
    how: '100 × (задачи с done = true) ÷ (все задачи). Если задач нет — показываем «—».',
    source: 'tasks (поле done меняется кнопкой «Выполнено»).',
    suffix: '%',
  },
  {
    key: 'overloaded_days',
    label: 'Перегруженных дней',
    measures: 'Главная проблема из идеи: день, в который человек запланировал больше, чем влезает.',
    how: 'Складываем часы невыполненных задач по каждой паре (пользователь, день работы) и считаем дни, где сумма > 8 ч.',
    source: 'tasks (plan_date, hours, done). Порог 8 ч записан в функции get_metrics; в приложении тот же '
      + 'порог задаёт DAY_LIMIT_HOURS в config.js — если меняете один, меняйте и другой.',
  },
  {
    key: 'deadline_conflicts',
    label: 'Конфликтов дедлайнов',
    measures: 'Второе отличие от аналогов: в один день надо сдать работу двум разным работодателям.',
    how: 'Группируем невыполненные задачи по (пользователь, deadline) и считаем дни, где разных job_id ≥ 2.',
    source: 'tasks (deadline, job_id, done) — job_id указывает, от какой работы задача.',
  },
  {
    key: 'error_rate',
    label: 'Доля ошибок ввода',
    measures: 'Насколько форма понятна: часто ли люди спотыкаются о проверки, прежде чем сохранить.',
    how: '100 × validation_error ÷ (validation_error + task_created).',
    source: 'events (validation_error пишется при каждой показанной ошибке формы).',
    suffix: '%',
  },
  {
    key: 'save_failures',
    label: 'Сбоев сохранения',
    measures: 'Сколько раз приложение не смогло записать данные (нет сети, отказ базы).',
    how: 'Количество событий save_failed.',
    source: 'events (name = \'save_failed\'), пишется в блоке catch при любой неудачной записи.',
  },
];

/* Расшифровка названий событий для таблицы внизу. */
const EVENT_NAMES = {
  session_start: 'вход в приложение',
  job_created: 'добавлена работа',
  job_updated: 'изменена карточка работы (название, цвет, оплата, заметки; суммы не записываются)',
  job_deleted: 'удалена работа',
  task_created: 'добавлена задача',
  task_updated: 'задача изменена (например, перенесена на другой день)',
  task_done: 'задача отмечена выполненной',
  task_moved: 'задачу перенесли: подсказкой при перегрузе, из «Не сделано», перетаскиванием или кнопкой ⇄',
  task_restored: 'удалённую задачу вернули кнопкой «Отменить»',
  task_deleted: 'задача удалена',
  validation_error: 'форма показала ошибку ввода',
  save_failed: 'не удалось сохранить',
  demo_seeded: 'созданы демо-данные',
  demo_cleared: 'демо-данные удалены',
};

let sb = null;

/** Экранирование HTML. Названия событий пишут сами пользователи (insert в events открыт
    каждому вошедшему), а панель публичная — без этого чужой «<script>» выполнился бы
    у любого, кто открыл ссылку. */
function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fmt(value, suffix = '') {
  if (value === null || value === undefined) return '—';
  return `${String(value).replace('.', ',')}${suffix}`;
}

function renderMetrics(data) {
  $('metrics').innerHTML = METRICS.map((m) => `
    <article class="metric">
      <div class="label">${m.label}</div>
      <div class="value">${esc(fmt(data[m.key], m.suffix || ''))}</div>
      <dl>
        <dt>Что измеряет</dt><dd>${m.measures}</dd>
        <dt>Как считается</dt><dd>${m.how}</dd>
        <dt>Откуда данные</dt><dd>${m.source}</dd>
      </dl>
    </article>`).join('');

  const byName = data.events_by_name || {};
  const rows = Object.keys(byName).sort((a, b) => byName[b] - byName[a]);
  $('eventsBody').innerHTML = rows.length
    ? rows.map((name) => `<tr><td><code>${esc(name)}</code></td><td>${Number(byName[name]) || 0}</td>
        <td class="muted">${esc(EVENT_NAMES[name] || '')}</td></tr>`).join('')
    : '<tr><td colspan="3" class="muted">Событий пока нет.</td></tr>';

  if (data.generated_at) {
    $('generatedAt').textContent = `Данные на ${new Date(data.generated_at).toLocaleString('ru-RU')}`;
  }
}

async function load() {
  const includeDemo = $('includeDemo').checked;
  $('demoNote').innerHTML = includeDemo
    ? 'Сейчас учебные записи (<span class="tag demo">демо</span>) включены в цифры — такие числа нельзя показывать как фактические.'
    : 'Сейчас учебные записи (<span class="tag demo">демо</span>) исключены — это фактические данные.';

  $('refreshBtn').disabled = true;
  try {
    const { data, error } = await sb.rpc('get_metrics', { include_demo: includeDemo });
    if (error) throw error;
    $('loadError').classList.add('hidden');
    renderMetrics(data || {});
  } catch (error) {
    $('loadError').textContent = navigator.onLine
      ? `Не удалось получить метрики: ${error.message || error}. Проверьте, что schema.sql применён в Supabase.`
      : 'Нет интернета — метрики не загрузились.';
    $('loadError').classList.remove('hidden');
  } finally {
    $('refreshBtn').disabled = false;
  }
}

function start() {
  const ok = CFG.SUPABASE_URL && CFG.SUPABASE_ANON_KEY
    && !String(CFG.SUPABASE_URL).includes('PASTE')
    && !String(CFG.SUPABASE_ANON_KEY).includes('PASTE');
  if (!ok) {
    $('configWarning').classList.remove('hidden');
    renderMetrics({});   // показываем карточки с прочерками и описаниями
    return;
  }
  sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY);
  $('includeDemo').addEventListener('change', load);
  $('refreshBtn').addEventListener('click', load);
  load();
}

document.addEventListener('DOMContentLoaded', start);
