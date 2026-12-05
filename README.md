# МультиПлан

**Все задачи со всех работ — в одной неделе.** Веб-приложение для людей, которые совмещают 2–3 работы:
показывает, от какой работы задача, какие дни перегружены и когда дедлайны разных работ сходятся в один день.

- Приложение: `index.html`
- Панель метрик: `dashboard.html`
- Учебный проект: ВШЭ, no-code разработка, ДЗ №2 «Командный MVP и данные».
  Команда: Романов Артемий, Байдацкий Артём.

---

## 1. Проблема и чем мы отличаемся

Человек работает в нескольких местах. Задачи и сроки приходят из разных мест: рабочий чат одной работы,
почта второй, сообщения от клиента. Единого плана нет, поэтому:

- путаются приоритеты — непонятно, что срочнее, если задачи от разных работодателей;
- задачи забываются, потому что живут в чужих переписках;
- сроки пропускаются;
- дни грузятся неравномерно: в один день 11 часов работы, в другой — час.

Todoist, TickTick, Trello, Taskade собирают задачи в одно место, но **не** отвечают на два вопроса,
которые и рвут расписание:

1. **перегружен ли этот день** (сумма часов больше нормы);
2. **не сходятся ли в один день дедлайны от разных работ** (конфликт, который нельзя «сдвинуть на вечер»).

МультиПлан показывает ровно это: у каждой задачи есть работа-владелец, у каждого дня — сумма часов,
метка «перегруз» и метка «конфликт дедлайнов».

## 2. Основной сценарий

1. Вход или регистрация по почте и паролю (Supabase Auth, подтверждение почты отключено).
2. Пользователь добавляет свои работы: название + цвет (цвет — это полоса слева у задачи).
3. Добавляет задачу: что сделать, от какой работы, срок сдачи (`deadline`),
   в какой день будет делать (`plan_date`, не позже срока), сколько часов займёт (0,5–24).
4. Видит подтверждение «Задача сохранена» и неделю по дням (пн–вс, недели листаются ← →, кнопка «Сегодня»):
   - в заголовке дня — сумма часов невыполненных задач;
   - больше 8 часов → метка **перегруз**;
   - дедлайны от двух и более разных работ в один день → метка **конфликт дедлайнов**.
5. Может отметить задачу выполненной, изменить (в том числе перенести на другой день), удалить —
   удаление подтверждается прямо в карточке задачи, без системных `alert`/`confirm`.
6. Сверху — сводка недели: часы, перегруженные дни, конфликты, сколько задач выполнено.

## 3. Как запустить

### Локально
Любой статический сервер (из-за CORS открывать файл как `file://` не нужно):

```bash
python3 -m http.server 8000
```

Затем открыть http://localhost:8000.

Проверить логику (нужен только Node, ничего ставить не надо):

```bash
node logic-test.mjs
```

### База
1. Supabase → создать проект.
2. SQL Editor → New query → вставить весь `schema.sql` → Run. Скрипт можно запускать повторно.
3. Authentication → Sign In / Providers → Email: выключить «Confirm email».
4. Project Settings → API: скопировать **Project URL** и **anon public** ключ в `config.js`.
   Ключ `service_role` в `config.js` не вставлять никогда — файл публичный.

### Хостинг
GitHub Pages: Settings → Pages → Deploy from a branch → `main` / `/ (root)`.

## 4. Схема данных

Три таблицы, все с `user_id` и включённым RLS (`schema.sql`).

### `jobs` — работы пользователя
| Поле | Тип | Смысл |
|---|---|---|
| `id` | uuid, PK | |
| `user_id` | uuid → `auth.users` | владелец, по умолчанию `auth.uid()` |
| `name` | text, 1–40 символов | название работы |
| `color` | text | цвет метки |
| `is_demo` | boolean | учебная (демо) запись |
| `created_at` | timestamptz | |

### `tasks` — задачи
| Поле | Тип | Смысл |
|---|---|---|
| `id` | uuid, PK | |
| `user_id` | uuid → `auth.users` | владелец |
| `job_id` | uuid → `jobs` | **от какой работы задача** — то, чего нет у аналогов |
| `title` | text, 1–120 | что сделать |
| `deadline` | date | срок сдачи |
| `plan_date` | date | в какой день делаю, `check (plan_date <= deadline)` |
| `hours` | numeric(4,1) | `check (hours > 0 and hours <= 24)` |
| `done` | boolean | выполнено |
| `is_demo` | boolean | учебная (демо) запись |
| `client_request_id` | uuid **unique** | защита от двойного нажатия |
| `created_at` | timestamptz | |

### `events` — события для метрик
| Поле | Тип | Смысл |
|---|---|---|
| `id` | bigint, PK | |
| `user_id` | uuid → `auth.users` | кто |
| `name` | text | `session_start`, `job_created`, `task_created`, `task_updated`, `task_done`, `task_deleted`, `validation_error`, `save_failed`, `demo_seeded`, `demo_cleared`, `job_deleted` |
| `props` | jsonb | подробности (id задачи, поле с ошибкой, текст сбоя) |
| `is_demo` | boolean | событие относится к демо-данным |
| `created_at` | timestamptz | |

### Права доступа (RLS)
- `jobs`, `tasks`: политика `for all using (user_id = auth.uid())` — пользователь видит и меняет только свои строки.
  Для `tasks` в `with check` дополнительно проверяется, что `job_id` — **своя** работа: привязать задачу к чужой работе нельзя.
- `events`: можно вставлять и читать только свои строки.
- Проверка: со второго аккаунта задачи первого не видны (см. `TESTS.md`).
- Панель метрик работает через функцию `get_metrics(include_demo)` — `security definer`, отдаёт только числа,
  поэтому доступна по ссылке без входа и при этом не раскрывает чужие записи.

## 5. Учебные записи отдельно от фактических

Кнопка **«Заполнить демо»** создаёт 3 работы и 8 задач с `is_demo = true` — специально с одним
перегруженным днём (9,5 ч в среду) и одним конфликтом дедлайнов (четверг: «Студия» и «Клиент А»).
В интерфейсе такие записи помечены плашкой «демо», кнопка **«Удалить демо»** убирает их одним нажатием.

В метрики демо по умолчанию **не входит**: `get_metrics(false)` фильтрует `not is_demo` и в задачах, и в событиях.
Переключатель на панели позволяет посмотреть цифры «вместе с демо» — такие числа нельзя показывать как фактические.

## 6. Метрики

Все цифры считает функция `get_metrics(include_demo boolean)` в базе; панель только показывает их
и объясняет для каждой: что измеряет, как считается, откуда данные.

| Метрика | Что измеряет | Источник |
|---|---|---|
| `active_users_7d` | сколько разных людей заходили за 7 дней | `events.session_start` |
| `tasks_created` | сколько раз добавление задачи дошло до конца | `events.task_created` |
| `tasks_in_db` | сколько задач лежит в базе сейчас | `tasks` |
| `done_rate` | доводят ли задачи до конца, % | `tasks.done` |
| `overloaded_days` | дней с суммой часов > 8 | `tasks.plan_date`, `tasks.hours` |
| `deadline_conflicts` | дней, где дедлайны от ≥2 разных работ | `tasks.deadline`, `tasks.job_id` |
| `error_rate` | доля ошибок ввода, % | `events.validation_error` / (`validation_error` + `task_created`) |
| `save_failures` | сколько раз не удалось сохранить | `events.save_failed` |
| `events_by_name` | все события по названиям | `events` |

Если событие не удалось отправить (нет интернета, сбой), оно кладётся в очередь в `localStorage`
и досылается при следующем входе или при возврате связи — поэтому `tasks_created` не теряется из-за офлайна.

## 7. Ручная сверка метрик

Запускать в Supabase → SQL Editor. Левая часть — то, что показывает панель, правая — исходные записи.
Цифры должны совпасть. Для варианта «включая демо» убрать условия `not is_demo`.

```sql
-- 0. Всё, что показывает панель, одним запросом
select public.get_metrics(false) as без_демо, public.get_metrics(true) as с_демо;
```

```sql
-- 1. active_users_7d
select count(distinct user_id)
from events
where name = 'session_start' and not is_demo and created_at > now() - interval '7 days';
```

```sql
-- 2. tasks_created и 3. tasks_in_db (вторая цифра меньше, если задачи удаляли)
select (select count(*) from events where name = 'task_created' and not is_demo) as tasks_created,
       (select count(*) from tasks where not is_demo)                            as tasks_in_db;
```

```sql
-- 4. done_rate
select count(*) filter (where done) as выполнено,
       count(*)                     as всего,
       round(100.0 * count(*) filter (where done) / nullif(count(*), 0), 1) as done_rate
from tasks where not is_demo;
```

```sql
-- 5. overloaded_days — и сразу видно, какие это дни
select user_id, plan_date, sum(hours) as часов
from tasks
where not is_demo and not done
group by user_id, plan_date
having sum(hours) > 8
order by часов desc;
```

```sql
-- 6. deadline_conflicts — какие дни и от каких работ
select t.user_id, t.deadline,
       count(distinct t.job_id) as разных_работ,
       string_agg(distinct j.name, ', ') as работы
from tasks t join jobs j on j.id = t.job_id
where not t.is_demo and not t.done
group by t.user_id, t.deadline
having count(distinct t.job_id) >= 2
order by t.deadline;
```

```sql
-- 7. error_rate — и на каких полях люди спотыкаются чаще всего
select props->>'field' as поле, count(*) as ошибок
from events
where name = 'validation_error' and not is_demo
group by 1 order by 2 desc;
```

```sql
-- 8. save_failures — с текстом сбоя
select created_at, props->>'what' as где, props->>'message' as сообщение
from events
where name = 'save_failed' and not is_demo
order by created_at desc;
```

```sql
-- 9. events_by_name
select name, count(*) from events where not is_demo group by name order by 2 desc;
```

```sql
-- 10. Проверка, что демо отделено от фактических записей
select is_demo, count(*) from tasks group by is_demo;
select is_demo, count(*) from events group by is_demo;
```

```sql
-- 11. Проверка защиты от двойного нажатия: дублей client_request_id быть не может (unique)
select client_request_id, count(*) from tasks
group by client_request_id having count(*) > 1;   -- должно быть пусто
```

## 8. Состав файлов

| Файл | Что внутри |
|---|---|
| `index.html` | разметка приложения: вход, работы, форма задачи, демо, неделя, тост |
| `style.css` | оформление, адаптив (на 375px неделя становится вертикальным списком) |
| `app.js` | вся логика: вход, работы, задачи, проверки, события, неделя, демо |
| `dashboard.html`, `dashboard.js` | панель метрик с объяснением каждой цифры |
| `config.js` | Project URL и anon key (service_role — никогда) |
| `schema.sql` | таблицы, RLS, функция `get_metrics` |
| `logic-test.mjs` | автопроверки логики без браузера и базы: `node logic-test.mjs` (49 проверок) |
| `TESTS.md` | таблица проверок: сценарий / ожидали / получили / что исправили |

## 9. Команда и роль ИИ

- **Романов Артемий** — Supabase (схема, RLS, применение `schema.sql`), проверки сценария, сверка метрик с таблицами.
- **Байдацкий Артём** — GitHub и хостинг, персона и сценарий, отчёт.
- **Claude (ИИ)** — писал код и схему базы по нашему описанию. Сценарий, права доступа и совпадение метрик
  с исходными записями команда проверяла сама вручную — результаты в `TESTS.md`.
