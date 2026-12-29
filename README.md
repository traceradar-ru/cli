# CLI Трейс Радара

Русский | [English](README.en.md)

`traceradar` — [Трейс Радар](https://traceradar.ru) из терминала и CI: серверы и их настройки файлом в репозитории, пауза проверок на время деплоя, сигналы из cron-задач, инциденты, страницы статуса, вебхуки и звонки. Работает через [публичный API](https://traceradar.ru/docs/api) по ключу проекта. Других пакетов не тянет, нужен только Node.js.

```console
$ traceradar servers list
ID                                    Название           Вид        Адрес                          Интервал   Статус    Отклик
01a23f10-7c2d-7a4b-8e1f-3b5c6d7e8f90  Сайт магазина      http       https://shop.example.ru        1 мин      работает  184 мс
01a24c5e-8f1a-7b2c-9d3e-4f5a6b7c8d9e  API оплаты         http       https://pay.example.ru/health  1 мин      сбой      5012 мс
01a23f22-4b6c-7d8e-9f0a-1b2c3d4e5f60  Ночной бэкап базы  heartbeat  —                              0 3 * * *  работает  —

Занято 3 из 50 — на все проекты владельца.
```

- [Установка](#установка)
- [Быстрый старт](#быстрый-старт)
- [Серверы](#серверы)
- [Серверы как код](#серверы-как-код)
- [Пауза на время деплоя](#пауза-на-время-деплоя)
- [Heartbeat: cron-задачи и скрипты](#heartbeat-cron-задачи-и-скрипты)
- [Примеры CI](#примеры-ci)
- [Все команды](#все-команды)
- [Скрипты: JSON, коды выхода, переменные](#скрипты-json-коды-выхода-переменные)
- [Безопасность ключа](#безопасность-ключа)
- [Разработка](#разработка)

## Установка

Нужен Node.js 22 или новее.

```bash
npm install -g @traceradar/cli
traceradar --version
```

Без установки — через `npx`, так удобно в CI:

```bash
npx -y @traceradar/cli servers list
```

Автодополнение команд и флагов:

```bash
echo 'eval "$(traceradar completion bash)"' >> ~/.bashrc
echo 'eval "$(traceradar completion zsh)"' >> ~/.zshrc        # после compinit
traceradar completion fish > ~/.config/fish/completions/traceradar.fish
```

## Быстрый старт

1. В кабинете откройте раздел **API** нужного проекта и создайте ключ. Дайте ему только те права, которые нужны. Доступ по API зависит от тарифа.
2. Сохраните ключ на этой машине. Он вводится без показа на экране и сразу проверяется:

   ```console
   $ traceradar login
   Ключ API (кабинет → раздел API, на экране не показывается):
   Готово: ключ «CI деплой» проверен.
   Сохранён в /home/anna/.config/traceradar/config.json
   ```

3. Посмотрите, что умеет ключ:

   ```console
   $ traceradar whoami
   Ключ:         CI деплой
   ID ключа:     01a236c0-5b1e-7d2a-9f3e-2c4b5a6d7e8f
   Проект:       01a236a3-5ff4-7e74-958e-7010eb613193
   Права:        servers.read
                 servers.edit
   Действует:    до 2027-03-09 13:15 (ещё 74 д 19 ч)
   Откуда ключ:  /home/anna/.config/traceradar/config.json
   ```

4. Добавьте сервер (нужно право `servers.create`):

   ```console
   $ traceradar servers add https://blog.example.ru --name Блог --ssl-check
   Регионы — как у сервера «Сайт магазина»; другие — флагом --region
   Добавлен «Блог» (http), ID 01a24c5e-8f1a-7b2c-9d3e-000000000004
   ```

Ключ принадлежит одному проекту, поэтому проект нигде указывать не нужно. Для другого проекта нужен другой ключ. Справка по любой команде — `traceradar <команда> --help`.

## Серверы

Вид проверки определяется по адресу: URL — `http`, IP — `ping`. Остальные виды задаёт `--type`.

```bash
traceradar servers add https://shop.example.ru --name "Магазин" --interval 1m --slow-ms 2000
traceradar servers add 203.0.113.10 --name "Шлюз"
traceradar servers add db.example.ru --type tcp --port 5432
traceradar servers add example.ru --type dns --dns A=203.0.113.10 --dns MX
traceradar servers add https://shop.example.ru --type keyword --keyword "В корзину"
traceradar servers add --type heartbeat --name "Ночной бэкап" --cron "0 3 * * *"
```

- **По умолчанию** — интервал 5 минут, метод GET, редиректы включены.
- **Регионы.** Списка регионов в API нет. Без `--region` новый сервер получает регионы первого сервера проекта. ID уже используемых регионов показывает `traceradar servers regions`. Сервер без регионов некому проверять, утилита об этом предупредит.
- **Время** — в секундах или как `30s`, `5m`, `1h30m`.
- **Авторизация проверки.** Пароль и токен берутся из переменной окружения: `--auth-type bearer --auth-password-env HEALTH_TOKEN`. Так же можно задать значение заголовка: `--header 'X-Token: $HEALTH_TOKEN'` (в одинарных кавычках).
- **Расширенные настройки** — флагом `--ext поле=значение`: `--ext screenshot=true --ext 'ssl_days=[14,3]'`. Поля называются как в `ext` [документации API](https://traceradar.ru/docs/api/servers).
- `--dry-run` показывает, что изменится, и ничего не меняет.

`servers update` меняет только то, что вы указали. Остальные настройки остаются прежними:

```console
$ traceradar servers update 01a24c5e-8f1a-7b2c-9d3e-4f5a6b7c8d9e --interval 30s --slow-ms 1500 --dry-run
Изменится «API оплаты»:
  interval: 60 → 30
  slow_ms: 0 → 1500

Это проверка (--dry-run): ничего не изменено.
```

Если сервер успели изменить в кабинете, пока команда работала, API откажет и чужая правка не потеряется. Повторите команду.

Отчёт за период:

```console
$ traceradar servers report 01a24c5e-8f1a-7b2c-9d3e-4f5a6b7c8d9e --period week
Период:       week, с 2026-12-02 13:00
Доступность:  99.93%
Проверок:     20160, из них сбоев 14
Отклик:       средний 198 мс, медиана 184, p95 312, максимум 980

Регион                                Проверен          Итог     Отклик  Ответ
01a1f0c2-1d3e-7f40-9a5b-6c7d8e9f0a1b  2026-12-09 13:14  успешно  184 мс  200
01a1f0c2-2e4f-7051-8b6c-7d8e9f0a1b2c  2026-12-09 13:14  успешно  201 мс  200
```

## Серверы как код

Серверы проекта можно хранить в репозитории, в файле `traceradar.json`, и менять через ревью.

```bash
traceradar export -o traceradar.json   # выгрузить то, что есть
traceradar diff                        # показать, что изменится
traceradar apply                       # привести проект к файлу
```

```json
{
  "project_id": "01a236a3-5ff4-7e74-958e-7010eb613193",
  "servers": [
    {
      "id": "01a23f10-7c2d-7a4b-8e1f-3b5c6d7e8f90",
      "name": "Сайт магазина",
      "type": "http",
      "target": "https://shop.example.ru",
      "method": "GET",
      "interval": 30,
      "regions": ["01a1f0c2-1d3e-7f40-9a5b-6c7d8e9f0a1b", "01a1f0c2-2e4f-7051-8b6c-7d8e9f0a1b2c"],
      "headers": [{ "name": "X-Token", "value": "$SHOP_TOKEN" }],
      "ssl_check": true
    },
    { "name": "Ночной бэкап", "type": "heartbeat", "cron": "0 3 * * *", "confirm_delay": 1800 }
  ]
}
```

```console
$ traceradar apply
~ изменить «Сайт магазина»
    interval: 60 → 30
+ создать «База данных» (tcp)
? «Выгрузка заказов» (01a24c5e-8f1a-7b2c-9d3e-000000000005) — нет в файле, останется как есть

Создать: 1, изменить: 1, без изменений: 3, нет в файле: 1.

✓ изменён «Сайт магазина»
✓ создан «База данных»

Готово: создано 1, изменено 1.
```

- **Поля** называются как в [API](https://traceradar.ru/docs/api/servers). Настройка, которой в файле нет, не меняется.
- **Сервер узнаётся** по `id`, а без него — по имени. Чтобы переименовать сервер, укажите в файле `id`. Без него новое имя создаст новый сервер.
- **`project_id`** не обязателен. Если он есть, а ключ от другого проекта, команда остановится до изменений.
- **Файл проверяется целиком** до первой записи: опечатка в пятом сервере не оставит первые четыре изменёнными.
- **`apply` ничего не удаляет.** Серверы, которых нет в файле, он только показывает. Вид проверки у существующего сервера тоже не меняет.
- **Повторять безопасно.** Если запись остановилась на ошибке, `apply` ещё раз продолжит с этого места.
- **Пауза** в файле не описывается: для неё есть `servers pause` и `servers resume`.

### Секреты в файле

Значение вида `$ИМЯ` берётся из переменной окружения: `"auth_password": "$SHOP_PASSWORD"`. Строку, которая сама начинается с `$`, пишите с двумя: `$$…`. Если переменная не задана, команда остановится до изменений.

`export` не выгружает пароли (API их не отдаёт), а значения заголовков заменяет ссылками и печатает список переменных, которые нужно задать. Без ссылки остаются только обычные заголовки вроде `Accept` и `User-Agent`. Адрес, логин и тело запроса выгружаются как есть — проверьте файл перед коммитом.

Пароль сравнить нельзя, поэтому после его смены запустите `traceradar apply --update-secrets`. В плане секретные значения не показываются.

## Пауза на время деплоя

Чтобы деплой не поднимал ложных тревог, поставьте проверки на паузу и верните их после:

```bash
traceradar servers pause --all --json > paused.json
# … деплой …
traceradar servers resume --from paused.json
```

`resume --from` возобновит только те серверы, которые поставила на паузу эта команда `pause`. Те, что стояли на паузе раньше, так и останутся. Вместо `--all` можно перечислить ID.

Если один сервер поставить на паузу не удалось, остальные всё равно обработаются, а код выхода будет `1`. Файл при этом останется рабочим.

## Heartbeat: cron-задачи и скрипты

Heartbeat следит за задачами, которые нельзя проверить снаружи: бэкапами, выгрузками, cron-скриптами. Адрес сигнала показывает `traceradar servers get <id>`. Командам подходит и адрес целиком, и только токен из него. Ключ API для сигналов не нужен.

Проще всего обернуть задачу в `heartbeat run`. Команда отправит сигнал о начале, выполнит задачу и отправит её код выхода:

```cron
TRACERADAR_HEARTBEAT=https://hb.traceradar.ru/p/ТОКЕН
0 3 * * * /usr/local/bin/traceradar heartbeat run -- /usr/local/bin/backup.sh
```

- Код выхода — тот же, что у вашей задачи. Если сигнал не ушёл, это только предупреждение: мониторинг не сломает задачу.
- Команда запускается напрямую, без shell. Для `|`, `&&` и переменных вызовите его сами: `-- sh -c 'pg_dump shop | gzip > shop.gz'`.
- С `--log` в журнал запусков уйдёт конец вывода, до 4000 символов. Не включайте его, если задача печатает секреты.
- В cron короткий `PATH`: укажите полный путь к `traceradar` (его покажет `which traceradar`), а если Node.js не находится — добавьте в crontab строку `PATH=…`.

Отдельные сигналы:

```bash
traceradar heartbeat start ТОКЕН
traceradar heartbeat ping ТОКЕН
traceradar heartbeat ping ТОКЕН --code 3
traceradar heartbeat fail ТОКЕН --message "Нет места на диске"
```

Адрес сигнала — секрет. Аргументы команды видят другие пользователи машины, поэтому на общих серверах передавайте его переменной `TRACERADAR_HEARTBEAT`.

## Примеры CI

Ключ храните в секретах CI, в переменной `TRACERADAR_API_KEY`. Для паузы нужны права `servers.read` и `servers.edit`, для `apply` — ещё `servers.create`.

### GitHub Actions

Пауза на время деплоя:

```yaml
name: Деплой
on:
  push:
    branches: [main]

jobs:
  deploy:
    runs-on: ubuntu-latest
    env:
      TRACERADAR_API_KEY: ${{ secrets.TRACERADAR_API_KEY }}
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 24
      - name: Пауза проверок
        run: npx -y @traceradar/cli servers pause --all --json > paused.json
      - name: Деплой
        run: ./deploy.sh
      - name: Возобновить проверки
        if: always()
        run: npx -y @traceradar/cli servers resume --from paused.json
```

Серверы как код — план в pull request, применение после слияния:

```yaml
name: Мониторинг
on:
  pull_request:
    paths: [traceradar.json]
  push:
    branches: [main]
    paths: [traceradar.json]

jobs:
  servers:
    runs-on: ubuntu-latest
    concurrency: traceradar
    env:
      TRACERADAR_API_KEY: ${{ secrets.TRACERADAR_API_KEY }}
      SHOP_TOKEN: ${{ secrets.SHOP_TOKEN }}
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 24
      - if: github.event_name == 'pull_request'
        run: npx -y @traceradar/cli diff
      - if: github.event_name == 'push'
        run: npx -y @traceradar/cli apply
```

### GitLab CI

```yaml
# TRACERADAR_API_KEY — Settings → CI/CD → Variables, с флагами Masked и Protected
stages: [deploy, monitoring]

default:
  image: node:24

deploy:
  stage: deploy
  script:
    - npx -y @traceradar/cli servers pause --all --json > paused.json
    - ./deploy.sh
  after_script:
    - npx -y @traceradar/cli servers resume --from paused.json
  rules:
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH

monitoring:
  stage: monitoring
  script:
    - npx -y @traceradar/cli apply
  rules:
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
      changes: [traceradar.json]
```

`if: always()` и `after_script` выполняются и после неудачного деплоя, поэтому проверки не останутся на паузе. GitLab не считает ошибку в `after_script` ошибкой задания: если `resume` не сработал, это видно только в журнале.

Чтобы новая версия утилиты не попала в CI сама, укажите её явно: `npx -y @traceradar/cli@0.1.1`.

## Все команды

У каждой команды есть `--help` с флагами и примерами.

### Ключ и служебное

| Команда | Что делает |
|---|---|
| `traceradar login` | сохранить ключ: скрытый ввод или stdin |
| `traceradar logout` | удалить сохранённый ключ |
| `traceradar whoami` | проект, права и срок ключа |
| `traceradar api <метод> <путь>` | любой запрос к API; тело — `--data '{…}'`, `--data @файл` или `--data -` |
| `traceradar completion <оболочка>` | скрипт автодополнения для bash, zsh или fish |

### Серверы

| Команда | Что делает |
|---|---|
| `traceradar servers list` | список; фильтры `--type`, `--status` |
| `traceradar servers get <id>` | настройки, последняя проверка, адрес сигнала heartbeat |
| `traceradar servers add [адрес]` | добавить |
| `traceradar servers update <id>` | изменить указанные настройки |
| `traceradar servers pause [id…]` | поставить на паузу; `--all` — все |
| `traceradar servers resume [id…]` | возобновить; `--all`, `--from paused.json` |
| `traceradar servers delete <id>` | удалить вместе с историей |
| `traceradar servers report <id>` | доступность и отклик; `--period`, `--region` |
| `traceradar servers incidents <id>` | история инцидентов сервера |
| `traceradar servers regions` | ID регионов, которые используют серверы проекта |
| `traceradar export` | выгрузить серверы в файл |
| `traceradar diff` | что изменит `apply` |
| `traceradar apply` | привести проект к файлу |

### Heartbeat

| Команда | Что делает |
|---|---|
| `traceradar heartbeat run [токен] -- команда …` | выполнить команду и отправить её код выхода |
| `traceradar heartbeat ping [токен]` | задача выполнена; `--code N` — с кодом выхода |
| `traceradar heartbeat start [токен]` | задача началась |
| `traceradar heartbeat fail [токен]` | задача упала |

### Инциденты

| Команда | Что делает |
|---|---|
| `traceradar incidents list` | список; `--status`, `--kind`, `--server`, `--search`, `--period`, `--days` |
| `traceradar incidents get <id>` | история и диагностика; `--full` — целиком |
| `traceradar incidents summary` | сводка за 30 дней |
| `traceradar incidents comment <id> [текст]` | комментарий; `--file` — из файла или stdin |
| `traceradar incidents assign <id> [участник]` | назначить ответственного; `--none` — снять |
| `traceradar incidents false-positive <id>` | отметить ложным; `--undo` — снять отметку |
| `traceradar incidents postmortem <id> [текст]` | записать разбор; `--clear` — убрать |
| `traceradar incidents resolve <id>` | закрыть идущий инцидент |
| `traceradar incidents analyze <id>` | попросить разбор Трейс AI |
| `traceradar incidents screenshot <id> [регион]` | сохранить снимок страницы в момент сбоя |
| `traceradar incidents delete <id>` | удалить завершённый инцидент |

```console
$ traceradar incidents list
ID                                    Сервер         Вид   Состояние  Причина               Начало            Длился
01a2f1c4-8e3b-7a10-9c2d-4b5e6f708192  Сайт магазина  сбой  идёт       Код ответа 503        2026-12-09 12:42  32 мин 50 с
01a2e8a0-1b2c-7d3e-8f40-5a6b7c8d9e0f  API платежей   сбой  устранён   Соединение отклонено  2026-12-07 01:05  12 мин 40 с

Всего 7, страница 1 из 4.
```

### Страницы статуса

| Команда | Что делает |
|---|---|
| `traceradar status-pages list` | страницы проекта |
| `traceradar status-pages get <id>` | страница с группами и серверами |
| `traceradar status-pages publish <id>` | опубликовать |
| `traceradar status-pages unpublish <id>` | скрыть |
| `traceradar status-pages reports list <страница>` | сообщения; `--kind incident` или `maintenance` |
| `traceradar status-pages reports get <страница> <сообщение>` | сообщение и ход работ |
| `traceradar status-pages reports create <страница>` | сообщить о сбое или работах |
| `traceradar status-pages reports add-update <страница> <сообщение>` | запись о ходе работ и новый статус |
| `traceradar status-pages reports update <страница> <сообщение>` | заголовок, время, серверы |
| `traceradar status-pages reports delete <страница> <сообщение>` | удалить |

```bash
traceradar status-pages reports create PAGE_ID --kind maintenance --title "Обновление базы" \
  --text "Сайт будет недоступен до часа" --starts-at 2026-12-20T03:00+03:00 --for 1h --service SERVER_ID
```

> `create` и `add-update` по умолчанию отправляют письмо подписчикам страницы. Без письма — `--no-notify`.

### Вебхуки

| Команда | Что делает |
|---|---|
| `traceradar webhooks list` | вебхуки проекта |
| `traceradar webhooks get <id>` | настройки; `--show-secret` — секрет подписи |
| `traceradar webhooks add <адрес>` | добавить; `--event`, `--retry-count`, `--retry-interval` |
| `traceradar webhooks update <id>` | изменить указанное |
| `traceradar webhooks enable <id>` | включить |
| `traceradar webhooks disable <id>` | выключить |
| `traceradar webhooks deliveries <id>` | последние доставки |
| `traceradar webhooks retry <id> <доставка>` | отправить доставку ещё раз |
| `traceradar webhooks delete <id>` | удалить |

### Уведомления, звонки, история

| Команда | Что делает |
|---|---|
| `traceradar notifications list` | каналы и правила создателя ключа |
| `traceradar notifications enable <канал>` | включить канал в проекте |
| `traceradar notifications disable <канал>` | выключить канал в проекте |
| `traceradar notifications rule <правило>` | `--on`, `--off`, `--all` или `--channel` |
| `traceradar calls list` | номера, порядок и настройки звонков |
| `traceradar calls log` | журнал звонков |
| `traceradar calls settings` | `--mode chain` — по кругу, до первого ответа, `--mode all` — всем сразу; `--attempts`, `--off-hours` |
| `traceradar calls order <id…>` | порядок обзвона: все номера проекта |
| `traceradar calls add <телефон>` | добавить номер |
| `traceradar calls update <id>` | изменить номер или расписание |
| `traceradar calls delete <id>` | удалить номер |
| `traceradar activity` | кто, что и когда изменил; фильтры `--section`, `--actor`, `--from` |

## Скрипты: JSON, коды выхода, переменные

С `--json` в stdout идёт только JSON, а ошибки — JSON в stderr. У команд чтения это ответ API: поля описаны в [документации](https://traceradar.ru/docs/api).

```bash
traceradar servers list --json | jq -r '.servers[] | select(.status == "down") | .name'
```

Ошибка:

```json
{
  "error": {
    "type": "no_api_key",
    "message": "Нет ключа API: выполните traceradar login или задайте переменную TRACERADAR_API_KEY"
  }
}
```

В скриптах проверяйте `error.type`: он не меняется. Текст `message` — для людей.

| Код выхода | Когда |
|---|---|
| `0` | успех |
| `1` | ошибка API или сети, часть серверов не обработана, удаление отменено |
| `2` | неверные аргументы или файл; до изменений дело не дошло |
| `3` | нет ключа, он не подходит, истёк или не имеет нужного права |

`heartbeat run` возвращает код вашей команды, `127` — если команда не найдена.

| Флаг | Что делает |
|---|---|
| `--json` | JSON вместо текста |
| `--yes`, `-y` | удалить без вопроса. Без терминала удаление без этого флага не выполняется |
| `--dry-run` | показать, что изменится (`servers add`, `servers update`, `apply`) |
| `--debug` | показать запросы к API в stderr, без ключа |
| `--help`, `-h` | справка |

| Переменная | Что задаёт |
|---|---|
| `TRACERADAR_API_KEY` | ключ API; важнее сохранённого командой `login` |
| `TRACERADAR_API_URL` | адрес API, по умолчанию `https://api.traceradar.ru/api/external/v1`; только HTTPS, HTTP — лишь для localhost |
| `TRACERADAR_HEARTBEAT` | адрес сигнала для команд `heartbeat` |
| `NO_COLOR` | вывод без цвета; вне терминала цвета нет и так |

При превышении лимита запросов утилита ждёт столько, сколько просит API, но не дольше минуты. После обрыва связи повторяется только чтение: изменение могло уже выполниться, поэтому утилита скажет об этом и остановится.

## Безопасность ключа

- **Файл.** `login` хранит ключ в `~/.config/traceradar/config.json` с правами `0600`, в Windows — в `%APPDATA%\traceradar`. Ключ лежит открытым текстом: на общей машине используйте переменную и отдельный ключ.
- **Не аргументом.** Флага для ключа нет намеренно: аргументы видны в истории команд и в списке процессов.
- **Только на свой адрес.** Ключ уходит на адрес API и не следует за перенаправлениями. Сохранённый ключ не отправляется на другой адрес, даже если изменить `TRACERADAR_API_URL`.
- **Минимум прав.** Для каждой задачи — свой ключ с нужными правами и сроком. Для `diff` хватит `servers.read`.
- **Журналы CI.** В выводе `servers list --json`, `servers get` и `webhooks list --json` есть секреты: адреса heartbeat, заголовки проверок, ключи подписи. Не печатайте его в публичный журнал.
- **Чужие pull request.** Файл `traceradar.json` может ссылаться на любую переменную окружения, а `apply` отправит её значение в настройки проверки. Не передавайте секреты сборкам из непроверенных форков.
- **Утечка.** Отзовите ключ в кабинете, в разделе **API**: он перестанет работать сразу.

Об уязвимостях пишите на info@traceradar.ru — подробнее в [SECURITY.md](SECURITY.md).

## Разработка

```bash
npm ci
npm run check            # проверка типов, тесты, сборка
node dist/index.js --help
```

Тесты работают без сети и ключа: мок API отвечает примерами из `spec/openapi.json` и отклоняет запросы, которых нет в спецификации.

## Лицензия

[MIT](LICENSE)
