<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/hero-en-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="../assets/hero-en.svg" />
  <img alt="dsh-workflow" src="../assets/hero-en.svg" width="100%" />
</picture>
<p>
  <a href="../../LICENSE"><img alt="License Apache-2.0" src="https://img.shields.io/badge/license-Apache_2.0-3A7BE0?style=flat-square&labelColor=24292F" /></a>
  <a href="../../package.json"><img alt="Node >=24" src="https://img.shields.io/badge/node-%E2%89%A524-3A7BE0?style=flat-square&labelColor=24292F&logo=node.js&logoColor=white" /></a>
  <a href="../../package.json"><img alt="DSH 0.2.x" src="https://img.shields.io/badge/dsh-0.2.x-3A7BE0?style=flat-square&labelColor=24292F" /></a>
  <a href="../../src/driver/dsh.ts"><img alt="TypeScript 5.9" src="https://img.shields.io/badge/typescript-5.9-3A7BE0?style=flat-square&labelColor=24292F&logo=typescript&logoColor=white" /></a>
  <a href="../../src/host/service.ts"><img alt="SQLite WAL" src="https://img.shields.io/badge/sqlite-WAL-3A7BE0?style=flat-square&labelColor=24292F&logo=sqlite&logoColor=white" /></a>
</p>
<p>
  <img alt="DeepSeek Harness" src="../assets/logo-dsh.png" width="22" height="22" align="absmiddle" />
  &nbsp;<strong>DeepSeek Harness</strong>
</p>
<p>
  <a href="../../README.md">简体中文</a> ·
  <a href="README.en.md">English</a> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.de.md">Deutsch</a> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.fr.md">Français</a> ·
  <a href="README.pt.md">Português</a> ·
  <strong>Русский</strong>
</p>
<p>
  <a href="#архитектура">01 Архитектура</a> &nbsp;&nbsp;
  <a href="#установка-и-использование">02 Установка</a> &nbsp;&nbsp;
  <a href="#возможности-и-интерфейс">03 Возможности</a> &nbsp;&nbsp;
  <a href="#интеграция">04 Интеграция</a> &nbsp;&nbsp;
  <a href="#структура-репозитория">05 Репозиторий</a> &nbsp;&nbsp;
</p>
</div>

**Типизированные устойчивые мультиагентные рабочие процессы для DeepSeek Harness (DSH).** Создавайте строго типизированные TypeScript-сценарии оркестрации прямо из чата с помощью `/workflow` и встроенного навыка `dynamic-workflows`: параллельный запуск субагентов, потоковые конвейеры `channel()`, карточки подтверждения, живая шкала этапов, структурированные артефакты и нативные настройки.

<p align="center">
  <img alt="Предпросмотр интерфейса Динамических процессов" src="../../docs/preview.svg" width="100%" />
</p>

> **Принципы и атрибуция**: Рабочие процессы **эфемерны и привязаны к диалогу** (без лишней постоянной вкладки слева), все параметры встроены в нативные настройки DSH, а плагин не зависит от официального Agent Teams. Компилятор и среда выполнения адаптированы из ZCode; подробности см. в [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md) и [LICENSE](../../LICENSE).

<img alt="01" src="../assets/route-01.svg" width="100%" />

## Архитектура

| Уровень | Основные компоненты | Назначение |
| --- | --- | --- |
| **Создание** | Команда `/workflow` + навык `dynamic-workflows` | Помогает модели спроектировать топологию субагентов и написать строгий TypeScript-скрипт встроенно или в `.dsh/workflow-drafts/` |
| **Компилятор и рантайм** | `vendor/zcode` + `src/driver/dsh.ts` | Проверяет `agent()`, `phase()`, `channel()`, `future()`, `hole()`, `files`/`git`/`world.run` и `artifact.*` в TypeScript 5.9 под управлением регулятора параллелизма |
| **Журнал SQLite WAL** | `~/.dsh/dsh-workflow/journal.sqlite` | Сохраняет этапы, узлы, артефакты, вопросы и пробелы между перезапусками с кэшированием в `AmendWorkflow` и возобновлением в `ResumeWorkflowRun` |
| **Нативный UI** | Карточки чата + док над полем ввода + панель деталей справа + Настройки | Проверяйте граф, прокручивайте горизонтальную шкалу и меняйте модель, параллелизм и песочницу прямо в диалоге |

<img alt="02" src="../assets/route-02.svg" width="100%" />

## Установка и использование

### Требования

| Зависимость | Требование | Примечания |
| --- | --- | --- |
| <img alt="DSH" src="../assets/logo-dsh.png" width="16" height="16" align="absmiddle" /> DeepSeek Harness | `>= 0.2.2-rc.1 < 0.3.0` | Работает в CLI, Web и Desktop |
| Node.js | `>= 24.0.0` | Использует встроенный `node:sqlite` и нативный ESM |
| [`dsh-sidebar-chat`](https://github.com/DDNdles/dsh-sidebar-chat) (рекомендуется) | `>= 0.1.0` | Открывает любого субагента во вкладке нативного просмотра чата только для чтения справа |

### Установка плагина

Скачайте `dsh-workflow-0.1.5.tgz` из [Releases](https://github.com/DDNdles/dsh-workflow/releases) или соберите из исходников:

```bash
git clone https://github.com/DDNdles/dsh-workflow.git
cd dsh-workflow
npm install
node scripts/verify.mjs
npm pack --pack-destination ~/.dsh/plugin-cache
```

**Вариант 1: Профиль CLI / Web**

```bash
dsh plugin --profile web add ~/.dsh/plugin-cache/dsh-workflow-0.1.5.tgz
node scripts/verify-profile.mjs --profile web
```

**Вариант 2: Desktop-клиент**

Установите `.tgz` через **Настройки → Плагины → Установить из файла** или встроенную CLI и перезапустите клиент:

```powershell
& "$env:LOCALAPPDATA\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop add "$env:USERPROFILE\.dsh\plugin-cache\dsh-workflow-0.1.5.tgz"
node scripts/verify-profile.mjs --profile desktop
```

После перезапуска:
1. В **Настройки → Динамические процессы** настройте режим запуска, подтверждение, песочницу и модель по умолчанию.
2. Введите `/workflow <задача>` в чате, проверьте этапы и подтвердите запуск.

<img alt="03" src="../assets/route-03.svg" width="100%" />

## Возможности и интерфейс

| Элемент / Функция | Расположение | Описание |
| --- | --- | --- |
| **Карточка подтверждения** | Лента чата | Показывает скомпилированный граф с выбором модели, прав песочницы, параллелизма и правками перед запуском |
| **Список этапов (Spine)** | Лента чата | Чёткие векторные индикаторы, сплошная вертикальная линия и бейджи субагентов справа с быстрым открытием сессии |
| **Компактный док шкалы** | Над полем ввода | В едином стиле с нативной панелью задач: раскрывает горизонтальную прокручиваемую шкалу этапов |
| **Вкладка деталей запуска** | Правая панель | Переключение графа и списка, живое изменение модели/прав/параллелизма, шаги, события, артефакты, код, вопросы и `hole()` |
| **6 типов артефактов** | Детали → Артефакты | `file`, `markdown`, `chart`, `table`, `metrics` и `board` (до 32 ID и 16 версий на запуск) |
| **Запрос моделей по требованию** | `ListModels` / `WorkflowModels` + Настройки | Не подмешивает список моделей заранее в контекст; модель по требованию запрашивает актуальные модели, уровни рассуждения, `[current]` и заметки через `ListModels`, а предпочтения обновляет через `WorkflowModels` или Настройки |

<img alt="04" src="../assets/route-04.svg" width="100%" />

## Интеграция

`dsh-workflow` интегрируется с [`dsh-sidebar-chat`](https://github.com/DDNdles/dsh-sidebar-chat) **без жёсткой зависимости**:

- **Если `dsh-sidebar-chat` установлен**: клик по субагенту вызывает `globalThis.__DSH_SIDEBAR_CHAT__.openSession(...)` и открывает его полную нативную историю только для чтения.
- **Если не установлен**: автоматический переход к встроенному просмотру субагента или транскрипта.

<img alt="05" src="../assets/route-05.svg" width="100%" />

## Структура репозитория

```text
dsh-workflow/
├── src/
│   ├── client/                   # UI: карточки, док над вводом, Spine/Timeline, детали, выбор модели, Настройки
│   ├── core/                     # Расчёт параллелизма и базовые утилиты
│   ├── driver/                   # Драйвер субагентов DSH и регулятор параллелизма
│   └── host/                     # Точка входа Cordis, 10 инструментов модели (включая ListModels / WorkflowModels), подтверждения и SQLite-журнал
├── vendor/zcode/                 # Компилятор, рантайм и модель визуализации процессов
├── skills/dynamic-workflows/     # Встроенная спецификация SKILL.md
├── locale/                       # 8 официальных языков DSH (zh / en / ja / de / es / fr / pt / ru)
├── docs/                         # Страницы описания плагина и векторные превью SVG
├── specs/parity.json             # Зафиксированный снимок контрактов
├── scripts/                      # build / verify / check-parity / install-profile / verify-profile
└── tests/                        # 20 наборов тестов (509 тестов)
```

<details>
<summary>Показать все 10 инструментов модели</summary>

| Инструмент | Назначение |
| --- | --- |
| `CreateWorkflow` | Компилирует `script` или `path` в строгом TypeScript, запрашивает подтверждение и запускает процесс в фоне |
| `AmendWorkflow` | Изменяет `run_id` с переиспользованием кэша неизменённых акторов или меняет `max_concurrency` на лету |
| `FillWorkflowHole` | Подставляет TypeScript-реализацию в ожидающий `hole()` и продолжает выполнение |
| `GetWorkflowRun` | Возвращает сводку, токены, этапы, субагентов, вопросы, пробелы, артефакты и результат |
| `ListWorkflowRuns` | Выводит список запусков текущей рабочей области по всем диалогам |
| `ResumeWorkflowRun` | Возобновляет остановленный (не `superseded`) запуск |
| `ResolveWorkflowQuestion` | Отвечает на активный вопрос `escalate` от субагента |
| `EvalWorkflowSnippet` | Синхронно выполняет TypeScript-фрагмент без субагентов |
| `ListModels` | Совместимый с ZCode read-only запрос каталога без параметров: возвращает доступные модели, `reasoningLevels`, `contextWindow`, `[current]` и заметки по требованию без предварительной подгрузки в контекст |
| `WorkflowModels` | Сохраняет или обновляет правила маршрутизации (`routing_guide`) и заметки по моделям (`model_notes`), а также поддерживает фильтр по провайдеру |

</details>
