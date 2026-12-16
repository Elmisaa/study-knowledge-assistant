# ИИ-ассистент для планирования и ведения базы знаний

Ассистент в Telegram и MAX принимает текст и голосовые, подготавливает задачи и заметки к подтверждению и отвечает по Markdown-хранилищу Obsidian. Код рассчитан на облачный тариф Cloudflare Workers Free. Записи хранятся в приватном репозитории GitHub Free.

- `bot/` — Worker, адаптеры Telegram и MAX, миграции D1 и тесты.
- `netlify/functions/max-relay.mjs` — HTTPS-шлюз для MAX с проверкой сертификата.
- `demo-vault/` — демонстрационное хранилище для закрытого репозитория.

## Запустить проверки

В Node.js 22.19+ с модулем `node:sqlite` выполни:

```sh
cd bot
npm test
```

Проверки исполняют код вебхуков, очереди, SQL, шлюза MAX и записи Markdown. В тестах ответы мессенджеров, GitHub и моделей подставляются. Для сквозной проверки нужен развёрнутый Worker и токен соответствующего мессенджера.

## Развернуть Worker и подключить Telegram

1. Создай бота через [@BotFather](https://t.me/BotFather) и сохрани токен. Начни чат со своим ботом и отправь `/start`. Укажи свой числовой Telegram ID в `OWNER_ID`. Если ID неизвестен, его можно увидеть в поле `message.from.id` через метод [getUpdates](https://core.telegram.org/bots/api#getupdates) до настройки вебхука.
2. Создай приватный репозиторий GitHub, добавь в него содержимое `demo-vault/` и сделай первый коммит в `main`. Выпусти [fine-grained personal access token](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens) для этого репозитория с разрешением **Contents: Read and write**. В `bot/wrangler.jsonc` задай `GITHUB_REPOSITORY` как `владелец/репозиторий`. Если используешь другую ветку, поменяй `GITHUB_BRANCH`.
3. Включи в аккаунте Cloudflare план Workers **Free** и подними D1 и очередь. Затем укажи полученный `database_id` в `bot/wrangler.jsonc`. Разверни Worker из каталога `bot`.

   ```sh
   cd bot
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
3. Разверни шлюз на [Netlify Free в пределах квоты](https://docs.netlify.com/build/functions/usage-and-billing/). Подключи этот репозиторий к Netlify, выбери ветку `main` и оставь корень репозитория базовым каталогом. Настройки `netlify.toml` опубликуют только папку `netlify/public` и функцию `/api/max-relay`. В настройках среды функции укажи `MAX_TOKEN`, многострочный `MAX_CA_PEM` и `MAX_RELAY_SECRET`. Для последнего подойдёт отдельное случайное значение из `openssl rand -hex 32`.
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
