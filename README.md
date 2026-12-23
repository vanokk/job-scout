# JobScout

JobScout помогает находить IT-вакансии, отбирать подходящие предложения и вести историю собственных откликов. Пользователь открывает оригинал, откликается вручную и отмечает результат. Повторный поиск сохраняет статус и заметки.

**Стадия проекта** — проектирование MVP. Команды установки и запуска появятся после проверки чистой установки в [задаче #2](https://github.com/vanokk/job-scout/issues/2).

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

Разработка и тестирование на Mac без Docker. Используем Node.js 24 и локальную MariaDB 11.4. GitHub Actions проверяет PR без деплоя. После завершения разработки на этапе #5 сравним Namecheap, VPS и AWS и подготовим деплой. Запуск в production требует отдельного решения Ивана.

## Планируемый стек

- `apps/web` — Next.js, React, TypeScript, TailAdmin Free, Tailwind CSS, React Hook Form и TanStack Query.
- `apps/api` — NestJS, OpenAPI, Drizzle и mysql2. API и один последовательный worker с ручным запуском одного прохода локально. Запуск по расписанию проверим на этапе #5.
- `packages/shared` — общие Zod-схемы и чистые функции.
- npm workspaces, ESLint, Prettier, Vitest, Playwright и GitHub Actions.

Файлы проектирования описывают запланированное поведение. Выполненные проверки фиксируются в связанных Issues и PR.
