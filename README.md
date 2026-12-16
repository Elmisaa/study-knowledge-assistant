# ИИ-ассистент для планирования и ведения базы знаний

Персональный Telegram-бот принимает текст и голосовые, подготавливает задачи и заметки к подтверждению и отвечает по Markdown-хранилищу Obsidian. Код рассчитан на облачный тариф Cloudflare Workers Free. Записи хранятся в приватном репозитории GitHub Free.

- `bot/` — Worker, очередь, миграция D1 и интеграционные тесты.
- `demo-vault/` — демонстрационное хранилище для закрытого репозитория.

## Запустить проверки

В Node.js 22.19+ с модулем `node:sqlite` выполни:

```sh
cd bot
npm test
```

Проверки исполняют код вебхука, очереди, SQL и записи Markdown. Telegram, GitHub и обе модели заменяются контролируемыми ответами. Для проверки реальных интеграций нужен развёрнутый Worker и свой бот.

## Развернуть на бесплатных тарифах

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

## Ограничения прототипа

Бот обслуживает один Telegram-аккаунт. Голосовые обрабатываются до 2 минут и 1,5 МБ. По одному запросу просматривается до 24 файлов Markdown, каждый до 32 КиБ. При большем хранилище файлы с совпадениями в названии получают приоритет, и бот отмечает, что просмотрена часть базы. Команда `/tasks` показывает до 20 открытых задач. Для текущей недели учитываются даты от сегодняшнего дня до воскресенья в настроенном часовом поясе.

Модели расходуют [общую суточную квоту Workers AI](https://developers.cloudflare.com/workers-ai/platform/pricing/). При её исчерпании или ограничении частоты бот возвращает сообщение об ограничении. В режиме Free обработка сверх квоты недоступна. Для работы используют обычный HTTPS-адрес workers.dev.
