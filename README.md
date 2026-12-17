# ИИ-ассистент для планирования и ведения базы знаний

Ассистент принимает текст и голосовые, показывает черновик и сохраняет подтверждённые задачи и заметки в Obsidian. Для работы из MAX или Telegram можно подключить календарь iCloud, который уже открыт в приложении «Календарь» на iPhone. Также доступны Google Calendar и локальный календарь macOS. Поддерживаются просмотр событий, проверка пересечений, перенос и повторяющиеся напоминания.

- `bot/` — Worker, локальный режим, адаптеры Telegram и MAX, миграции D1 и тесты.
- `netlify/functions/max-relay.mjs` — HTTPS-шлюз для MAX с проверкой сертификата.
- `demo-vault/` — демонстрационное хранилище для закрытого репозитория.
- `skills/coursework-formatting/` — требования к Word-документу по материалам в корне проекта.

## Запустить проверки

В Node.js 22.19+ с модулем `node:sqlite` выполни:

```sh
cd bot
npm ci
npm test
```

Проверки исполняют код вебхуков, очереди, SQL, шлюза MAX и записи Markdown. В тестах ответы мессенджеров, GitHub и моделей подставляются. Для проверки в Telegram или MAX нужен развёрнутый Worker и токен соответствующего мессенджера. Локальный сценарий можно запустить отдельно.

## Проверить локально

Локальный режим работает в терминале с обычной папкой Obsidian. Разбор запроса выполняется в Ollama на `http://127.0.0.1:11434/api/chat`, Markdown сохраняется в выбранную папку. GitHub, Cloudflare, Netlify, Telegram и MAX для этого запуска не нужны. Для личного хранилища выбери папку без Obsidian Sync, iCloud и других средств синхронизации.

Для запуска на Mac ориентируйся на macOS 14+, 8 ГБ оперативной памяти и 10 ГБ свободного места. 16 ГБ удобнее при одновременной работе с Obsidian, браузером и моделями. Это оценка для планирования установки, а не измеренный минимум. Qwen3 4B занимает около 2,5 ГБ на диске, Whisper Small — около 0,5 ГБ. Дополнительное место нужно для Ollama, Python, зависимостей и хранилища. Для аудио используется процессор. Ollama поддерживает GPU на Apple Silicon. [Требования Ollama на Mac](https://docs.ollama.com/macos), [Qwen3 4B](https://ollama.com/library/qwen3:4b), [файлы Whisper Small](https://huggingface.co/Systran/faster-whisper-small/tree/main).

1. Проверь `node --version`. Проект рассчитан на Node.js 22.19 или новее. Из корня проекта запусти `npm --prefix bot test`. Для этого шага модели, аккаунты и ключи не нужны.
2. Установи [Ollama](https://ollama.com/download/mac). Если приложение уже запущено, закрой его. В отдельном окне терминала запусти сервер только на локальном адресе с выключенными облачными функциями. Оставь окно открытым.

   ```sh
   OLLAMA_NO_CLOUD=1 OLLAMA_HOST=127.0.0.1:11434 ollama serve
   ```

3. Во втором окне терминала скачай [Qwen3 4B](https://ollama.com/library/qwen3:4b). Загрузка весов требует сети. Последующие локальные запросы используют эти веса.

   ```sh
   ollama pull qwen3:4b
   ```

4. В корне проекта запусти демонстрацию. Команда скопирует пример в отдельную временную папку и напечатает её путь.

   ```sh
   npm --prefix bot run local -- --demo
   ```

5. В появившейся строке ввода спроси «Что в заметках про структуру защиты?». Затем введи «Поставь задачу подготовить слайды на пятницу и запиши идею начать с короткой демонстрации». Проверь черновик и введи `да`. Введи `/tasks`, чтобы увидеть задачу. Убедись, что после ответа `нет` новый файл не создаётся. Команда `/exit` закрывает ассистента.
6. В Obsidian открой путь, который вывел терминал, через «Открыть папку как хранилище». В папках `Задачи` и `Заметки` будут созданные Markdown-файлы. Для личной базы подставь путь к своей локальной папке.

   ```sh
   npm --prefix bot run local -- --vault "/полный/путь/к/папке Obsidian"
   ```

### Проверить локальное аудио

Для текста хватит Ollama. Для аудио установи [faster-whisper](https://github.com/SYSTRAN/faster-whisper) в отдельное окружение и один раз скачай многоязычную модель Whisper Small. Следующие команды выполняются из корня проекта.

```sh
mkdir -p "$HOME/.study-assistant"
python3 -m venv "$HOME/.study-assistant/venv"
"$HOME/.study-assistant/venv/bin/python" -m pip install -r bot/local/requirements.txt
"$HOME/.study-assistant/venv/bin/python" bot/local/whisper.py --download "$HOME/.study-assistant/whisper-small"
```

Запиши короткий запрос в «Диктофоне» и экспортируй файл, например в M4A. Укажи существующую папку базы и путь к записи. Whisper обработает файл на компьютере, а текст будет передан в ту же локальную Ollama. Используй `--demo` вместо `--vault "..."` для проверки с образцом.

```sh
npm --prefix bot run local -- --vault "/полный/путь/к/папке Obsidian" \
  --audio "/полный/путь/к/записи.m4a" \
  --python "$HOME/.study-assistant/venv/bin/python" \
  --whisper-model "$HOME/.study-assistant/whisper-small"
```

### Запланировать дела и события

- «По дифурам контрольная во вторник на следующей неделе, запиши задачу подготовиться. Темы укажу позже». После подтверждения запись появится в Obsidian. Команды `/tasks today`, `/tasks week` и `/tasks overdue` показывают задачи за нужный период.
- «Запиши приём врача в календарь на эту пятницу в 16:00». Ассистент покажет дату, время и найденные пересечения. После подтверждения он добавит событие и сообщит результат. Если длительность не названа, черновик предлагает 30 минут. Просьба «поставь задачу на пятницу» создаёт только задачу.
- «Перенеси приём врача с пятницы на понедельник в 17:00». Ассистент ищет исходное событие в подключённом календаре и показывает новый интервал. Если найдено несколько совпадений, укажи точное название или исходную дату. Для повторяющегося события перенос касается найденного экземпляра.
- «Поставь напоминание о приёме лекарства утром и вечером в течение 30 дней». Когда программа уточнит время, можно ответить «В 8:00 и 20:00». После подтверждения календарь получит две ежедневные серии, по 30 отметок каждая. Уведомления показывает приложение календаря в соответствии с его настройками и разрешениями ОС. Бот сообщает о записи, отдельная рассылка из чата не запускается.

Команды `/calendar`, `/calendar week` и `/calendar 2026-12-18` читают расписание подключённого календаря. Если запись в календарь не подтвердилась, в облачном чате доступна кнопка повтора, локально введи `/calendar retry` с тем же календарём и той же папкой. Сохранённые задачи Obsidian повторно не создаются.

### Подключить календарь «На моём Mac»

1. В приложении «Календарь» создай отдельный календарь в разделе «На моём Mac». Только календари этого раздела доступны локальному модулю. [Руководство Apple](https://support.apple.com/guide/calendar/add-calendars-and-calendar-accounts-icl4308d6701/mac).
2. На macOS 14+ установи Xcode или инструменты командной строки Xcode. Из корня проекта собери помощник и получи ID календаря. При первом запуске macOS предложит разрешить доступ к событиям.

   ```sh
   sh bot/local/mac-calendar/build.sh
   npm --prefix bot run local -- --list-mac-calendars
   ```

3. Запусти ассистента с выбранным календарём. Для проверки попробуй `/calendar`, создай пробное событие и проверь его в приложении «Календарь».

   ```sh
   npm --prefix bot run local -- --vault "/путь/к/Obsidian" --mac-calendar "ID"
   ```

### Подключить календарь iCloud на iPhone

1. На iPhone включи «Календарь iCloud» в настройках iCloud. Во встроенном приложении «Календарь» выбери календарь из раздела iCloud. Для первого прогона можно создать отдельный календарь «Ассистент» в этом разделе. [Настройка iCloud Calendar на iPhone](https://support.apple.com/en-us/guide/icloud/mme4d73a8727/icloud).
2. В Apple Account включи двухфакторную аутентификацию и в разделе «Вход и безопасность» создай отдельный пароль для приложения. Он используется для входа в CalDAV — интерфейс работы с календарём iCloud по HTTPS. [Пароли приложений Apple](https://support.apple.com/en-us/102654).
3. В корне проекта установи зависимости и запусти поиск календарей. Команды ввода переменных ниже рассчитаны на zsh. Выбери строку с именем своего календаря и скопируй указанный в ней HTTPS-адрес.

   ```zsh
   npm --prefix bot ci
   read -r 'ICLOUD_USERNAME?Адрес Apple Account: '
   read -rs 'ICLOUD_APP_PASSWORD?Пароль приложения Apple: '; print
   export ICLOUD_USERNAME ICLOUD_APP_PASSWORD
   npm --prefix bot run icloud:list
   unset ICLOUD_USERNAME ICLOUD_APP_PASSWORD
   ```

4. В папке `bot` разверни обновлённый Worker и добавь три секрета. В `ICLOUD_CALENDAR_URL` введи адрес из предыдущего шага. Для облачного бота настройки iCloud имеют приоритет над Google Calendar. При неполных настройках iCloud календарные команды ждут подключения.

   ```sh
   npx wrangler@4 deploy
   npx wrangler@4 secret put ICLOUD_USERNAME
   npx wrangler@4 secret put ICLOUD_APP_PASSWORD
   npx wrangler@4 secret put ICLOUD_CALENDAR_URL
   ```

5. В MAX введи `/calendar week` и проверь список. Попроси добавить тестовое событие с временем, подтверди черновик и открой его на iPhone. Затем попроси перенести это событие и сравни время в чате и в приложении. Для проверки в обратном направлении создай событие на iPhone в том же календаре iCloud и прочитай список через бота. Уведомления показывает приложение «Календарь» в соответствии с настройками устройства.

Календарный адаптер обращается из Cloudflare к выбранному календарю iCloud. Это работает при выключенном Mac. Даты и названия событий передаются в iCloud, а файлы базы знаний остаются в настроенном приватном репозитории GitHub. Полностью локальный вариант с календарём «На моём Mac» описан выше.

### Подключить Google Calendar

1. В Google Cloud создай проект и включи Google Calendar API. Настрой экран согласия и добавь свой Google-аккаунт в тестовые пользователи, если приложение в статусе Testing. Создай OAuth-клиент типа Desktop app и сохрани его JSON вне репозитория. В настройках своего календаря найди ID календаря. Скрипт использует разрешение на события календарей, которыми владеет пользователь. [Настройка OAuth](https://developers.google.com/identity/protocols/oauth2/native-app), [разрешения Calendar API](https://developers.google.com/workspace/calendar/api/auth).
2. Из корня проекта запусти команду и открой напечатанную ссылку. После выдачи доступа скрипт запишет данные подключения в новый файл. Для внешнего приложения в статусе Testing токен Calendar может требовать повторной авторизации через семь дней. [Сроки действия токенов Google](https://developers.google.com/identity/protocols/oauth2#expiration).

   ```sh
   npm --prefix bot run auth:google -- "/путь/client.json" "/путь/google-calendar.json" "ID_календаря"
   ```

3. Для использования в локальном терминале укажи файл подключения. Обработка заметок и аудио остаётся локальной, а названия и даты календарных записей отправляются в Google. Для полностью локального варианта используй календарь «На моём Mac» или запуск без календаря.

   ```sh
   npm --prefix bot run local -- --vault "/путь/к/Obsidian" --google-calendar "/путь/google-calendar.json"
   ```

4. Для Telegram или MAX примени последнюю миграцию D1, разверни обновлённый код и передай ключи как секреты Worker. Выполняй команды из папки `bot` после базовой настройки Cloudflare.

   ```sh
   npx wrangler@4 d1 migrations apply study-assistant --remote
   npx wrangler@4 deploy
   npx wrangler@4 secret bulk "/путь/google-calendar.json"
   ```

### Модели, маршруты запросов и стоимость

| Режим | Распознавание и разбор | Где лежат заметки |
|---|---|---|
| Локальный терминал | Whisper Small через faster-whisper для аудиофайла и Qwen3 4B через API Ollama на `127.0.0.1` для разбора и ответов | Markdown-файлы в выбранной папке Obsidian |
| Telegram и MAX | Whisper Large V3 Turbo (`@cf/openai/whisper-large-v3-turbo`) и Gemma 4 26B A4B (`@cf/google/gemma-4-26b-a4b-it`) через Workers AI | Markdown-файлы в приватном репозитории GitHub, который можно открыть в Obsidian |

В облаке Telegram или MAX отправляет событие в Cloudflare Worker. Для голосового Worker загружает аудио из мессенджера и передаёт его Whisper. Gemma получает текст команды, а при ответе по базе также до четырёх найденных фрагментов и их пути. Обе модели выполняются в Cloudflare через привязку `AI`. Очередь содержит события, D1 хранит черновики и состояние обработки, а GitHub — подтверждённые записи. MAX использует шлюз Netlify для загрузки аудио и отправки ответов. Сообщения также обрабатываются самим мессенджером.

[Workers AI Free](https://developers.cloudflare.com/workers-ai/platform/pricing/) даёт 10 000 вычислительных единиц в сутки на аккаунт, общих для обеих облачных моделей. Workers, D1, Queues и Netlify тоже имеют бесплатные квоты, а [GitHub Free](https://docs.github.com/en/get-started/learning-about-github/githubs-plans) поддерживает приватные репозитории. На планах Free после исчерпания квот вызовы останавливаются в соответствии с условиями сервиса. Локальный запуск использует вычисления компьютера и скачанные веса, оплату за запросы к моделям он не требует.

## Развернуть Worker и подключить Telegram

1. Создай бота через [@BotFather](https://t.me/BotFather) и сохрани токен. Начни чат со своим ботом и отправь `/start`. Укажи свой числовой Telegram ID в `OWNER_ID`. Если ID неизвестен, его можно увидеть в поле `message.from.id` через метод [getUpdates](https://core.telegram.org/bots/api#getupdates) до настройки вебхука.
2. Создай приватный репозиторий GitHub, добавь в него содержимое `demo-vault/` и сделай первый коммит в `main`. Выпусти [fine-grained personal access token](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens) для этого репозитория с разрешением **Contents: Read and write**. В `bot/wrangler.jsonc` задай `GITHUB_REPOSITORY` как `владелец/репозиторий`. Если используешь другую ветку, поменяй `GITHUB_BRANCH`.
3. Включи в аккаунте Cloudflare план Workers **Free** и подними D1 и очередь. Затем укажи полученный `database_id` в `bot/wrangler.jsonc`. Разверни Worker из каталога `bot`.

   ```sh
   cd bot
   npm ci
   npx wrangler@4 login
   npx wrangler@4 d1 create study-assistant
   npx wrangler@4 queues create study-assistant-updates
   # Впиши database_id из вывода и значения OWNER_ID и GITHUB_REPOSITORY.
   npx wrangler@4 d1 migrations apply study-assistant --remote
   npx wrangler@4 deploy
   ```

4. Сохрани три секрета. Используй один случайный `WEBHOOK_SECRET` для Cloudflare и Telegram, например значение команды `openssl rand -hex 32`. Не добавляй секреты в репозиторий.

   ```sh
   npx wrangler@4 secret put TELEGRAM_TOKEN
   npx wrangler@4 secret put GITHUB_TOKEN
   npx wrangler@4 secret put WEBHOOK_SECRET
   ```

5. Передай `TELEGRAM_TOKEN` и `WEBHOOK_SECRET` скрипту через переменные окружения. В терминале zsh их можно ввести без отображения и записи значений в историю. Подставь URL Worker из вывода команды deploy.

   ```zsh
   read -rs 'TELEGRAM_TOKEN?Токен Telegram: '; print
   read -rs 'WEBHOOK_SECRET?Секрет вебхука: '; print
   export TELEGRAM_TOKEN WEBHOOK_SECRET
   npm run register -- https://имя-воркера.твой-поддомен.workers.dev
   unset TELEGRAM_TOKEN WEBHOOK_SECRET
   ```

6. Для работы в Obsidian клонируй приватный репозиторий через Git, открой каталог репозитория как хранилище и установи [плагин Git](https://community.obsidian.md/plugins/obsidian-git). Включи получение изменений при старте. После редактирования заметок в Obsidian отправляй изменения через плагин. В GitHub бот читает заметки из папки `vault`. Бот работает независимо от того, открыт ли Obsidian.
7. В Telegram проверь `/start`, отправь короткое русское голосовое с просьбой создать задачу и заметку, подтверди черновик и проверь файлы в GitHub и Obsidian. Спроси «Что в заметках про структуру защиты?» и выполни `/tasks`. Чтобы закрыть задачу, отметь её чекбокс в Obsidian и синхронизируй изменения через Git.

## Подключить MAX

MAX и Telegram можно подключить одновременно или по отдельности. Они работают с одной базой задач и заметок. Подтверждение черновика привязано к мессенджеру, в котором он был создан.

1. Создай бота на [платформе MAX для партнёров](https://dev.max.ru/docs/chatbots/bots-create/create) и получи токен. Для создания бота нужен верифицированный профиль организации, ИП или самозанятого. Открой личный диалог со своим ботом и нажми «Начать».
2. Возьми корневой сертификат Минцифры в формате PEM на [Госуслугах](https://www.gosuslugi.ru/landing/crt). API MAX использует эту цепочку TLS. Шлюз добавляет сертификат к доверенным только для своих запросов к API и медиахостам MAX. Для одноразовой регистрации вебхука Node может прочитать тот же PEM через `NODE_EXTRA_CA_CERTS`.
3. Разверни шлюз на [Netlify Free в пределах квоты](https://docs.netlify.com/manage/billing/billing-for-credit-based-plans/credit-based-pricing-plans/). Из корня проекта выполни `npx netlify-cli login` и `npx netlify-cli sites:create`. В настройках среды функции укажи `MAX_TOKEN`, многострочный `MAX_CA_PEM`, `MAX_RELAY_SECRET` и `AWS_LAMBDA_JS_RUNTIME=nodejs24.x`. Для секрета подойдёт отдельное случайное значение из `openssl rand -hex 32`. Опубликуй шлюз командой `npx netlify-cli deploy --prod`. Настройки `netlify.toml` задают папку `netlify/public` и путь к функции `/api/max-relay`.
4. Укажи `MAX_OWNER_ID` в `bot/wrangler.jsonc`. Это числовой ID твоего аккаунта MAX в виде строки. До регистрации вебхука можно отправить `/start` боту и узнать ID командой из каталога `bot`, запустив её с переменными `MAX_TOKEN` и `NODE_EXTRA_CA_CERTS`:

   ```sh
   npm run register:max -- --owner
   ```

5. В `bot/wrangler.jsonc` укажи `MAX_RELAY_URL` вида `https://твой-сайт.netlify.app/api/max-relay` и настройки GitHub/D1 из раздела развёртывания Worker. Добавь в Worker секреты `MAX_RELAY_SECRET` (тот же, что в Netlify) и `MAX_WEBHOOK_SECRET` (отдельное случайное значение). Для обновления существующего Worker сначала примени миграции, затем разверни код:

   ```sh
   npx wrangler@4 d1 migrations apply study-assistant --remote
   npx wrangler@4 deploy
   npx wrangler@4 secret put MAX_RELAY_SECRET
   npx wrangler@4 secret put MAX_WEBHOOK_SECRET
   ```

6. Зарегистрируй вебхук MAX. Используй адрес того же Worker, что и для Telegram. Скрипт сам подставит путь `/max`.

   ```zsh
   read -rs 'MAX_TOKEN?Токен MAX: '; print
   read -rs 'MAX_WEBHOOK_SECRET?Секрет вебхука MAX: '; print
   export MAX_TOKEN MAX_WEBHOOK_SECRET
   NODE_EXTRA_CA_CERTS=/полный/путь/до/max-ca.pem npm run register:max -- https://имя-воркера.твой-поддомен.workers.dev
   unset MAX_TOKEN MAX_WEBHOOK_SECRET
   ```

7. Отправь в MAX короткое голосовое с задачей и заметкой. Проверь, что появляются кнопки «Сохранить» и «Отмена». Сравни список `/tasks` и ответ по заметкам в MAX и Telegram. Настройки Telegram (`OWNER_ID`, `TELEGRAM_TOKEN`, `WEBHOOK_SECRET`) нужны только при подключении Telegram.

Если среда выполнения Worker уже доверяет сертификату MAX, можно подключить API напрямую, указав `MAX_TOKEN` как секрет Worker и оставив `MAX_RELAY_URL` пустым. Для стандартного Cloudflare Worker предусмотрен шлюз.

## Ограничения прототипа

Бот обслуживает один аккаунт владельца в каждом подключённом мессенджере. Размер голосовых ограничен 1,5 МБ. При наличии длительности в событии также проверяется лимит в 2 минуты. По одному запросу просматривается до 24 файлов Markdown, каждый до 32 КиБ. При большем хранилище файлы с совпадениями в названии получают приоритет, и бот отмечает, что просмотрена часть базы. Команда `/tasks` показывает до 20 открытых задач. Для текущей недели учитываются даты от сегодняшнего дня до воскресенья в настроенном часовом поясе.

Модели расходуют [общую суточную квоту Workers AI](https://developers.cloudflare.com/workers-ai/platform/pricing/). При её исчерпании или ограничении частоты бот возвращает сообщение об ограничении. В режиме Free обработка сверх квоты недоступна. Для работы используют обычный HTTPS-адрес workers.dev.
