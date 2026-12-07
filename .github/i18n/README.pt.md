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
  <strong>Português</strong> ·
  <a href="README.ru.md">Русский</a>
</p>
<p>
  <a href="#arquitetura">01 Arquitetura</a> &nbsp;&nbsp;
  <a href="#instalação-e-uso">02 Instalação</a> &nbsp;&nbsp;
  <a href="#recursos-e-interface">03 Recursos</a> &nbsp;&nbsp;
  <a href="#integração">04 Integração</a> &nbsp;&nbsp;
  <a href="#estrutura-do-repositório">05 Repositório</a> &nbsp;&nbsp;
</p>
</div>

**Fluxos dinâmicos multiagente, tipados e duráveis para DeepSeek Harness (DSH).** Crie scripts de orquestração em TypeScript diretamente no chat via `/workflow` e a skill integrada `dynamic-workflows`, com execução paralela de subagentes, pipelines `channel()`, cartões de confirmação, linha do tempo ao vivo, artefatos estruturados e configurações nativas.

<p align="center">
  <img alt="Pré-visualização da interface de Fluxos dinâmicos" src="../../docs/preview.svg" width="100%" />
</p>

> **Escopo e atribuição**: Os fluxos são **efêmeros e vinculados à conversa** (sem página permanente extra na barra lateral esquerda), todas as preferências ficam nas Configurações nativas do DSH e o plugin não depende de Agent Teams. O compilador e o runtime são adaptados do ZCode; consulte [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md) e [LICENSE](../../LICENSE).

<img alt="01" src="../assets/route-01.svg" width="100%" />

## Arquitetura

| Camada | Componentes principais | Responsabilidade |
| --- | --- | --- |
| **Autoria** | Comando `/workflow` + skill `dynamic-workflows` | Orienta o modelo a projetar topologias de subagentes e escrever scripts TypeScript estritos inline ou em `.dsh/workflow-drafts/` |
| **Compilador & Runtime** | `vendor/zcode` + `src/driver/dsh.ts` | Valida `agent()`, `phase()`, `channel()`, `future()`, `hole()`, `files`/`git`/`world.run` e `artifact.*` em TypeScript 5.9 com controle de concorrência |
| **Diário durável** | SQLite WAL (`~/.dsh/dsh-workflow/journal.sqlite`) | Persiste fases, nós, artefatos, perguntas e lacunas entre reinicializações com cache em `AmendWorkflow` e retomada em `ResumeWorkflowRun` |
| **Interface nativa** | Cartões no chat + barra acima do compositor + detalhe lateral + Configurações | Revise grafos, role a linha do tempo horizontal e ajuste modelo, concorrência ou sandbox sem sair do chat |

<img alt="02" src="../assets/route-02.svg" width="100%" />

## Instalação e uso

### Requisitos

| Dependência | Requisito | Notas |
| --- | --- | --- |
| <img alt="DSH" src="../assets/logo-dsh.png" width="16" height="16" align="absmiddle" /> DeepSeek Harness | `>= 0.2.2-rc.1 < 0.3.0` | Compatível com CLI, Web e Desktop |
| Node.js | `>= 24.0.0` | Usa `node:sqlite` integrado e ESM nativo |
| [`dsh-sidebar-chat`](https://github.com/DDNdles/dsh-sidebar-chat) (recomendado) | `>= 0.1.0` | Abre qualquer subagente clicado em uma aba nativa somente leitura na barra lateral direita |

### Instalar o plugin

Baixe `dsh-workflow-0.1.4.tgz` em [Releases](https://github.com/DDNdles/dsh-workflow/releases) ou compile a partir do código-fonte:

```bash
git clone https://github.com/DDNdles/dsh-workflow.git
cd dsh-workflow
npm install
node scripts/verify.mjs
npm pack --pack-destination ~/.dsh/plugin-cache
```

**Opção 1: Perfil CLI / Web**

```bash
dsh plugin --profile web add ~/.dsh/plugin-cache/dsh-workflow-0.1.4.tgz
node scripts/verify-profile.mjs --profile web
```

**Opção 2: Cliente Desktop**

Instale o `.tgz` em **Configurações → Plugins → Instalar de arquivo** ou pela CLI do Desktop e reinicie o aplicativo:

```powershell
& "$env:LOCALAPPDATA\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop add "$env:USERPROFILE\.dsh\plugin-cache\dsh-workflow-0.1.4.tgz"
node scripts/verify-profile.mjs --profile desktop
```

Após reiniciar:
1. Abra **Configurações → Fluxos dinâmicos** para ajustar acionamento, confirmação, sandbox e modelo padrão.
2. Digite `/workflow <instruções>` em qualquer chat, revise as fases e aprove para iniciar.

<img alt="03" src="../assets/route-03.svg" width="100%" />

## Recursos e interface

| Superfície / Recurso | Local | Detalhes |
| --- | --- | --- |
| **Cartão de confirmação** | Fluxo do chat | Exibe o grafo compilado com seletor de modelo em tempo real, permissões de sandbox, concorrência e feedback de revisão |
| **Lista de fases (Spine)** | Fluxo do chat | Indicadores vetoriais nítidos, trilho vertical contínuo e avatares de subagentes alinhados à direita com abertura direta da sessão |
| **Barra compacta de tempo** | Acima do compositor | Visual idêntico ao painel nativo de Tarefas com linha do tempo horizontal expansível e rolável |
| **Aba de detalhes** | Barra lateral direita | Alterna grafo e lista, ajusta modelo/sandbox/concorrência ao vivo e inspeciona etapas, eventos, artefatos, código, perguntas e `hole()` |
| **6 tipos de artefatos** | Detalhes → Artefatos | `file`, `markdown`, `chart`, `table`, `metrics` e `board` (até 32 IDs e 16 versões por execução) |
| **Consulta de modelos sob demanda** | `ListModels` / `WorkflowModels` + Configurações | Não injeta previamente a lista de modelos no contexto; o modelo consulta modelos configurados, níveis de raciocínio, `[current]` e notas via `ListModels` somente leitura, e atualiza preferências com `WorkflowModels` ou Configurações |

<img alt="04" src="../assets/route-04.svg" width="100%" />

## Integração

`dsh-workflow` integra-se de forma desacoplada ao [`dsh-sidebar-chat`](https://github.com/DDNdles/dsh-sidebar-chat) **sem dependência rígida**:

- **Com `dsh-sidebar-chat` instalado**: Clicar em um subagente abre seu histórico completo nativo somente leitura na barra lateral direita via `globalThis.__DSH_SIDEBAR_CHAT__.openSession(...)`.
- **Sem `dsh-sidebar-chat`**: Os subagentes permanecem apenas para exibição (não clicáveis), sem afetar os recursos principais.

<img alt="05" src="../assets/route-05.svg" width="100%" />

## Estrutura do repositório

```text
dsh-workflow/
├── src/
│   ├── client/                   # UI: cartões, dock do compositor, Spine/Timeline, detalhes, seletor de modelo, Configurações
│   ├── core/                     # Cálculo de concorrência e utilitários
│   ├── driver/                   # Driver de subagentes DSH e governador de concorrência
│   └── host/                     # Entrada Cordis, 10 ferramentas de modelo (incl. ListModels / WorkflowModels), aprovações e diário SQLite
├── vendor/zcode/                 # Compilador, runtime e modelo visual de fluxos dinâmicos
├── skills/dynamic-workflows/     # Especificação integrada SKILL.md
├── locale/                       # 8 idiomas oficiais do DSH (zh / en / ja / de / es / fr / pt / ru)
├── docs/                         # Páginas de detalhes e prévias SVG
├── specs/parity.json             # Snapshot congelado de contratos
├── scripts/                      # build / verify / check-parity / install-profile / verify-profile
└── tests/                        # 20 suítes (509 testes unitários e de integração)
```

<details>
<summary>Ver as 10 ferramentas expostas ao modelo</summary>

| Ferramenta | Finalidade |
| --- | --- |
| `CreateWorkflow` | Compila `script` ou `path` em TypeScript estrito, solicita confirmação e inicia o fluxo em segundo plano |
| `AmendWorkflow` | Revisa um `run_id` reaproveitando cache de atores inalterados ou ajusta `max_concurrency` ao vivo |
| `FillWorkflowHole` | Injeta código TypeScript em um `hole()` aguardando e retoma a execução |
| `GetWorkflowRun` | Retorna resumo, tokens, fases, subagentes, perguntas, lacunas, artefatos e resultado |
| `ListWorkflowRuns` | Lista execuções do workspace atual entre conversas |
| `ResumeWorkflowRun` | Retoma uma execução interrompida (não `superseded`) |
| `ResolveWorkflowQuestion` | Responde a uma pergunta `escalate` ativa de um subagente |
| `EvalWorkflowSnippet` | Avalia de forma síncrona um trecho TypeScript sem subagentes |
| `ListModels` | Consulta de catálogo somente leitura sem argumentos (alinhada ao ZCode): lista modelos ao vivo, `reasoningLevels`, `contextWindow`, `[current]` e notas sob demanda sem pré-injeção no contexto |
| `WorkflowModels` | Salva ou atualiza o guia de roteamento (`routing_guide`) e notas por modelo (`model_notes`), ou filtra por provedor |

</details>
