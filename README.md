# JobScout

JobScout помогает находить IT-вакансии, отбирать подходящие предложения и вести историю собственных откликов. Пользователь открывает оригинал, откликается вручную и отмечает результат. Повторный поиск сохраняет статус и заметки.

**Текущая версия** показывает состояние локального API. Возможности первого релиза описаны ниже.

## С чего начать

| Вопрос | Документ |
|---|---|
| Что входит в первый релиз? | [План MVP](docs/planning/mvp-plan.md) |
| Что сейчас в работе? | [GitHub Project](https://github.com/users/vanokk/projects/3/views/1) |
| Как работать с Codex? | [Правила проекта](AGENTS.md) и [инструкции ролей](docs/contributing/codex.md) |
| Где можно запускать поиск? | [Проверка среды](docs/planning/epic-0.md) |
| Как устроено хранение? | [Целевая модель v0.3](docs/architecture/data-model.md) |
| Как разделены модули? | [Проект backend v0.1](docs/architecture/backend-architecture.md) |
| Как описать новое поведение? | [Шаблон спецификации](docs/specs/template.md) |

## Соглашения разработки

- [Правила кода](docs/guidelines/code.md) — TypeScript, имена, импорты и форматирование.
- [Архитектура кода](docs/guidelines/architecture.md) — границы Next.js, NestJS и shared.
- [Интерфейс](docs/design.md) и [стили](docs/guidelines/styling.md) — TailAdmin, Tailwind и BEM для локальных CSS Modules.
- [Проверки](docs/guidelines/testing.md) — требования по типу изменения.

## Первый релиз

Вход по email, один активный профиль в интерфейсе, ручной запуск поиска по RSS, фильтры, список, статусы, заметки и история сканов. Первым подключаем DOU, затем Djinni. До подтверждения доступности и условий использования каждого источника работаем с локальными примерами.

## Среда разработки

Разработка и тестирование на Mac без Docker. Используем Node.js 24 и локальную MariaDB 11.4. Проверки PR запускаем локально. Настройку CI отложили до отдельного решения. После завершения разработки на этапе #5 сравним Namecheap, VPS и AWS и подготовим деплой. Запуск в production требует отдельного решения Ивана.

### Установка и запуск

Для текущей версии нужны Node.js 24.x, npm 11 или новее и свободные порты 3000 и 3001. Для установки зависимостей нужен доступ к npm registry. Для сборки и запуска достаточно установленных пакетов, отдельная настройка базы данных и переменных окружения не требуется.

Если используете nvm, выполните в корне репозитория следующие команды. При установленной Node.js 24 без nvm начните с `npm ci`.

```sh
nvm install
nvm use
npm ci
npm run dev
```

Перед PR выполните `npm run check` и `npm run build`. Для браузерного smoke-теста один раз установите Chromium командой `npx playwright install chromium`, затем запустите `npm run test:e2e`. Playwright сам запускает локальные web и API на портах 3100 и 3101.

Команда запускает оба приложения. Откройте [экран JobScout](http://127.0.0.1:3000). Для остановки нажмите Ctrl+C в терминале запуска. Если порт API занят, запуск прервётся до старта web. Для выбора других портов выполните `PORT=3100 API_PORT=3101 npm run dev` и откройте порт 3100.

Для проверки на стандартных портах откройте второй терминал и выполните оба запроса.

```sh
curl -fsS http://127.0.0.1:3001/health
curl -fsS http://127.0.0.1:3000/api/health
```

При работающих приложениях оба запроса возвращают HTTP 200 и `{"status":"ok"}`. Next направляет запрос к локальному NestJS и сверяет ответ с общей Zod-схемой. При недоступности API или нарушении контракта маршрут Next возвращает HTTP 503. Для сборки остановите приложения и выполните `npm run build` в корне.

| Workspace | Назначение |
|---|---|
| `apps/web` | Next.js App Router, Tailwind CSS, экран JobScout и серверный маршрут проверки API |
| `apps/api` | NestJS, `GET /health` на `127.0.0.1:3001` |
| `packages/shared` | Общая Zod-схема и выведенный из неё тип ответа |

Все три пакета используют TypeScript strict и один корневой `package-lock.json`. Сборка компилирует shared, API и web в порядке зависимостей. [Пример экрана при работающем API](docs/screenshots/local-api.png).

Палитра бренда и светлый вариант Badge адаптированы из TailAdmin Free. Copyright © 2023 TailAdmin. [Токены](https://github.com/TailAdmin/free-nextjs-admin-dashboard/blob/28d5c8c98d87965fdd7fd387ad084b848e2b8807/src/app/globals.css), [Badge](https://github.com/TailAdmin/free-nextjs-admin-dashboard/blob/28d5c8c98d87965fdd7fd387ad084b848e2b8807/src/components/ui/badge.tsx), [лицензия MIT](apps/web/TAILADMIN-LICENSE).

### MariaDB для следующих этапов

Для отдельной локальной MariaDB 11.4 на Mac с Homebrew сначала убедитесь, что порт 3306 и каталог данных Homebrew свободны. Установите `brew install mariadb@11.4`. Перед запуском проверьте инициализацию каталога данных и привязку к 127.0.0.1. Запуск без автозагрузки — `brew services run mariadb@11.4`, остановка — `brew services stop mariadb@11.4`.

Используйте отдельную тестовую БД `job_scout_test` с utf8mb4 и локального пользователя с правами только на неё. Скопируйте `.env.test.example` в `.env.test`, укажите пользователя и пароль и ограничьте доступ к файлу (`chmod 600 .env.test`). `npm run test:integration` проверяет локальное подключение и версию MariaDB; тест не создаёт и не меняет таблицы. Запускать его можно после настройки БД. [Результаты проверки MariaDB и параметры](docs/planning/epic-0.md).

## Планируемый стек

- `apps/web` — Next.js, React, TypeScript, TailAdmin Free, Tailwind CSS, React Hook Form и TanStack Query.
- `apps/api` — NestJS, OpenAPI, Drizzle и mysql2. API и один последовательный worker с ручным запуском одного прохода локально. Запуск по расписанию проверим на этапе #5.
- `packages/shared` — общие Zod-схемы и чистые функции.
- npm workspaces, ESLint, Prettier, Vitest и Playwright.

Файлы проектирования описывают запланированное поведение. Выполненные проверки фиксируются в связанных Issues и PR.
