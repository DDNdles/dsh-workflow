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
  <strong>Español</strong> ·
  <a href="README.fr.md">Français</a> ·
  <a href="README.pt.md">Português</a> ·
  <a href="README.ru.md">Русский</a>
</p>
<p>
  <a href="#arquitectura">01 Arquitectura</a> &nbsp;&nbsp;
  <a href="#instalación-y-uso">02 Instalación</a> &nbsp;&nbsp;
  <a href="#capacidades-e-interfaz">03 Capacidades</a> &nbsp;&nbsp;
  <a href="#integración">04 Integración</a> &nbsp;&nbsp;
  <a href="#estructura-del-repositorio">05 Repositorio</a> &nbsp;&nbsp;
</p>
</div>

**Flujos de trabajo dinámicos multiagente, tipados y duraderos para DeepSeek Harness (DSH).** Crea scripts de orquestación en TypeScript directamente desde el chat mediante `/workflow` y la habilidad integrada `dynamic-workflows`, con paralelismo de subagentes, tuberías `channel()`, tarjetas de confirmación, líneas de tiempo en vivo, artefactos estructurados e integración nativa en Ajustes.

<p align="center">
  <img alt="Vista previa de la interfaz de Flujos dinámicos" src="../../docs/preview.svg" width="100%" />
</p>

> **Alcance y atribución**: Los flujos son **efímeros y vinculados a cada conversación** (sin añadir páginas permanentes en la barra lateral izquierda), toda la configuración reside en los Ajustes nativos de DSH y funciona sin depender de Agent Teams. El compilador y el runtime derivan de ZCode; consulta [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md) y [LICENSE](../../LICENSE).

<img alt="01" src="../assets/route-01.svg" width="100%" />

## Arquitectura

| Capa | Componentes | Responsabilidad |
| --- | --- | --- |
| **Autoría** | Comando `/workflow` + habilidad `dynamic-workflows` | Guía al modelo para diseñar topologías de subagentes y escribir scripts TypeScript estrictos en línea o en `.dsh/workflow-drafts/` |
| **Compilador y Runtime** | `vendor/zcode` + `src/driver/dsh.ts` | Valida `agent()`, `phase()`, `channel()`, `future()`, `hole()`, `files`/`git`/`world.run` y `artifact.*` con TypeScript 5.9 y gestiona la concurrencia |
| **Registro Duradero** | SQLite WAL (`~/.dsh/dsh-workflow/journal.sqlite`) | Persiste fases, nodos, artefactos, preguntas y huecos entre reinicios con caché en `AmendWorkflow` y reanudación en `ResumeWorkflowRun` |
| **Interfaz Nativa** | Tarjetas en chat + barra superior al compositor + detalle lateral + Ajustes | Revisa grafos, desplázate por la línea de tiempo horizontal y ajusta modelo, concurrencia o sandbox sin salir del chat |

<img alt="02" src="../assets/route-02.svg" width="100%" />

## Instalación y uso

### Requisitos

| Dependencia | Requisito | Notas |
| --- | --- | --- |
| <img alt="DSH" src="../assets/logo-dsh.png" width="16" height="16" align="absmiddle" /> DeepSeek Harness | `>= 0.2.2-rc.1 < 0.3.0` | Compatible con CLI, Web y Desktop |
| Node.js | `>= 24.0.0` | Usa `node:sqlite` integrado y ESM nativo |
| [`dsh-sidebar-chat`](https://github.com/DDNdles/dsh-sidebar-chat) (recomendado) | `>= 0.1.0` | Abre cualquier subagente en una pestaña nativa de solo lectura en la barra lateral derecha |

### Instalar el complemento

Descarga `dsh-workflow-0.1.4.tgz` desde [Releases](https://github.com/DDNdles/dsh-workflow/releases) o compílalo desde el código fuente:

```bash
git clone https://github.com/DDNdles/dsh-workflow.git
cd dsh-workflow
npm install
node scripts/verify.mjs
npm pack --pack-destination ~/.dsh/plugin-cache
```

**Opción 1: Perfil CLI / Web**

```bash
dsh plugin --profile web add ~/.dsh/plugin-cache/dsh-workflow-0.1.4.tgz
node scripts/verify-profile.mjs --profile web
```

**Opción 2: Cliente Desktop**

Instala el `.tgz` en **Ajustes → Complementos → Instalar desde archivo** o mediante la CLI incluida en Desktop y reinicia:

```powershell
& "$env:LOCALAPPDATA\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop add "$env:USERPROFILE\.dsh\plugin-cache\dsh-workflow-0.1.4.tgz"
node scripts/verify-profile.mjs --profile desktop
```

Tras reiniciar:
1. Abre **Ajustes → Flujos dinámicos** para configurar activación, confirmación, sandbox y modelo predeterminado.
2. Escribe `/workflow <instrucciones>` en cualquier chat, revisa las fases y aprueba el lanzamiento.

<img alt="03" src="../assets/route-03.svg" width="100%" />

## Capacidades e interfaz

| Superficie / Función | Ubicación | Detalles |
| --- | --- | --- |
| **Tarjeta de confirmación** | Hilo del chat | Muestra el grafo compilado con selector de modelo en vivo, permisos de sandbox, concurrencia y comentarios de revisión |
| **Lista de fases (Spine)** | Hilo del chat | Indicadores vectoriales, línea vertical continua e insignias de subagentes alineadas a la derecha con acceso directo a cada sesión |
| **Barra compacta de tiempo** | Sobre el compositor | Estética idéntica al panel nativo de Tareas con línea de tiempo horizontal desplazable |
| **Pestaña de detalle** | Barra lateral derecha | Alterna grafo y lista, ajusta modelo/sandbox/concurrencia en vivo e inspecciona pasos, eventos, artefactos, código, preguntas y `hole()` |
| **6 tipos de artefactos** | Detalle → Artefactos | `file`, `markdown`, `chart`, `table`, `metrics` y `board` (hasta 32 IDs y 16 versiones por ejecución) |
| **Consulta de modelos bajo demanda** | `ListModels` / `WorkflowModels` + Ajustes | Evita inyectar el catálogo de modelos por adelantado en el contexto; el modelo consulta modelos activos, niveles de razonamiento, `[current]` y notas con `ListModels`, y actualiza preferencias mediante `WorkflowModels` o Ajustes |

<img alt="04" src="../assets/route-04.svg" width="100%" />

## Integración

`dsh-workflow` se integra de forma desacoplada con [`dsh-sidebar-chat`](https://github.com/DDNdles/dsh-sidebar-chat) **sin dependencia obligatoria**:

- **Con `dsh-sidebar-chat` instalado**: Al pulsar un subagente se abre su conversación nativa completa de solo lectura en la barra lateral derecha mediante `globalThis.__DSH_SIDEBAR_CHAT__.openSession(...)`.
- **Sin `dsh-sidebar-chat`**: Los subagentes se muestran sin interacción (no clicables), manteniendo todas las funciones principales.

<img alt="05" src="../assets/route-05.svg" width="100%" />

## Estructura del repositorio

```text
dsh-workflow/
├── src/
│   ├── client/                   # UI: tarjetas, barra sobre compositor, Spine/Timeline, detalle, selector de modelo, Ajustes
│   ├── core/                     # Concurrencia y utilidades de dominio
│   ├── driver/                   # Controlador de subagentes DSH y gobernador de concurrencia
│   └── host/                     # Entrada Cordis, 10 herramientas de modelo (incl. ListModels / WorkflowModels), aprobaciones y diario SQLite
├── vendor/zcode/                 # Compilador, runtime y modelo visual de flujos dinámicos
├── skills/dynamic-workflows/     # Especificación integrada SKILL.md
├── locale/                       # 8 idiomas oficiales de DSH (zh / en / ja / de / es / fr / pt / ru)
├── docs/                         # Páginas de detalle y vistas previas SVG
├── specs/parity.json             # Instantánea congelada de contratos
├── scripts/                      # build / verify / check-parity / install-profile / verify-profile
└── tests/                        # 20 suites (509 pruebas unitarias y de integración)
```

<details>
<summary>Ver las 10 herramientas para el modelo</summary>

| Herramienta | Propósito |
| --- | --- |
| `CreateWorkflow` | Compila un `script` o `path` en TypeScript estricto, solicita confirmación y lanza la ejecución en segundo plano |
| `AmendWorkflow` | Modifica un `run_id` reutilizando caché de actores sin cambios o ajusta `max_concurrency` en vivo |
| `FillWorkflowHole` | Inyecta código TypeScript en un `hole()` pendiente y reanuda la ejecución |
| `GetWorkflowRun` | Devuelve resumen, tokens, fases, subagentes, preguntas, huecos, artefactos y resultado |
| `ListWorkflowRuns` | Lista ejecuciones del espacio de trabajo actual entre conversaciones |
| `ResumeWorkflowRun` | Reanuda una ejecución detenida (no `superseded`) |
| `ResolveWorkflowQuestion` | Responde a una pregunta `escalate` activa de un subagente |
| `EvalWorkflowSnippet` | Evalúa de forma síncrona un fragmento TypeScript sin subagentes |
| `ListModels` | Consulta de catálogo de solo lectura sin argumentos (alineada con ZCode): lista modelos en vivo, `reasoningLevels`, `contextWindow`, `[current]` y notas bajo demanda sin preinyectarlos en el contexto |
| `WorkflowModels` | Guarda o actualiza preferencias de enrutamiento (`routing_guide`) y notas por modelo (`model_notes`), o filtra por proveedor |

</details>
