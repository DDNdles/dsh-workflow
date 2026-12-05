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
  <strong>Français</strong> ·
  <a href="README.pt.md">Português</a> ·
  <a href="README.ru.md">Русский</a>
</p>
<p>
  <a href="#architecture">01 Architecture</a> &nbsp;&nbsp;
  <a href="#installation-et-utilisation">02 Installation</a> &nbsp;&nbsp;
  <a href="#fonctionnalités-et-interface">03 Fonctionnalités</a> &nbsp;&nbsp;
  <a href="#intégration">04 Intégration</a> &nbsp;&nbsp;
  <a href="#structure-du-dépôt">05 Dépôt</a> &nbsp;&nbsp;
</p>
</div>

**Workflows dynamiques multi-agents, typés et durables pour DeepSeek Harness (DSH).** Écrivez des scripts d'orchestration TypeScript vérifiés à la compilation directement depuis une conversation via `/workflow` et la compétence intégrée `dynamic-workflows`, avec fan-out parallèle, pipelines `channel()`, cartes de confirmation, chronologie en direct, artefacts structurés et réglages natifs.

<p align="center">
  <img alt="Aperçu de l'interface Workflows dynamiques" src="../../docs/preview.svg" width="100%" />
</p>

> **Périmètre et attribution** : Les workflows sont **éphémères et rattachés à la conversation** (aucune page permanente ajoutée à la barre latérale gauche), tous les paramètres résident dans les Paramètres natifs de DSH et le plugin fonctionne indépendamment d'Agent Teams. Le compilateur et le runtime sont adaptés de ZCode ; voir [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md) et [LICENSE](../../LICENSE).

<img alt="01" src="../assets/route-01.svg" width="100%" />

## Architecture

| Couche | Composants clés | Responsabilité |
| --- | --- | --- |
| **Création** | Commande `/workflow` + compétence `dynamic-workflows` | Guide le modèle pour concevoir la topologie des sous-agents et rédiger un script TypeScript strict en ligne ou dans `.dsh/workflow-drafts/` |
| **Compilateur & Runtime** | `vendor/zcode` + `src/driver/dsh.ts` | Vérifie `agent()`, `phase()`, `channel()`, `future()`, `hole()`, `files`/`git`/`world.run` et `artifact.*` avec TypeScript 5.9 sous gouverneur de concurrence |
| **Journal durable** | SQLite WAL (`~/.dsh/dsh-workflow/journal.sqlite`) | Persiste phases, nœuds, artefacts, questions et trous entre redémarrages avec réutilisation de cache (`AmendWorkflow`) et reprise (`ResumeWorkflowRun`) |
| **Interface native** | Cartes de chat + dock au-dessus de la saisie + détail à droite + Paramètres | Inspectez le graphe, faites défiler la chronologie horizontale et réglez modèle, concurrence ou sandbox sans quitter le chat |

<img alt="02" src="../assets/route-02.svg" width="100%" />

## Installation et utilisation

### Prérequis

| Dépendance | Exigence | Notes |
| --- | --- | --- |
| <img alt="DSH" src="../assets/logo-dsh.png" width="16" height="16" align="absmiddle" /> DeepSeek Harness | `>= 0.2.2-rc.1 < 0.3.0` | Compatible CLI, Web et Desktop |
| Node.js | `>= 24.0.0` | Utilise `node:sqlite` intégré et ESM natif |
| [`dsh-sidebar-chat`](https://github.com/DDNdles/dsh-sidebar-chat) (recommandé) | `>= 0.1.0` | Ouvre tout sous-agent cliqué dans un onglet natif en lecture seule dans la barre latérale droite |

### Installer le plugin

Téléchargez `dsh-workflow-0.1.2.tgz` depuis [Releases](https://github.com/DDNdles/dsh-workflow/releases) ou construisez-le depuis les sources :

```bash
git clone https://github.com/DDNdles/dsh-workflow.git
cd dsh-workflow
npm install
node scripts/verify.mjs
npm pack --pack-destination ~/.dsh/plugin-cache
```

**Option 1 : Profil CLI / Web**

```bash
dsh plugin --profile web add ~/.dsh/plugin-cache/dsh-workflow-0.1.2.tgz
node scripts/verify-profile.mjs --profile web
```

**Option 2 : Client Desktop**

Installez le `.tgz` via **Paramètres → Plugins → Installer depuis un fichier** ou avec la CLI Desktop, puis redémarrez :

```powershell
& "$env:LOCALAPPDATA\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop add "$env:USERPROFILE\.dsh\plugin-cache\dsh-workflow-0.1.2.tgz"
node scripts/verify-profile.mjs --profile desktop
```

Après redémarrage :
1. Ouvrez **Paramètres → Workflows dynamiques** pour régler le déclenchement, la confirmation, la sandbox et le modèle par défaut.
2. Saisissez `/workflow <instructions>` dans une conversation, vérifiez les phases et lancez l'exécution.

<img alt="03" src="../assets/route-03.svg" width="100%" />

## Fonctionnalités et interface

| Surface / Fonction | Emplacement | Détails |
| --- | --- | --- |
| **Carte de confirmation** | Fil du chat | Affiche le graphe compilé avec sélecteur de modèle en direct, sandbox, concurrence et retours de modification |
| **Liste de phases (Spine)** | Fil du chat | Voyants vectoriels nets, rail vertical continu et badges de sous-agents alignés à droite avec ouverture directe de session |
| **Dock chronologique compact** | Au-dessus de la saisie | Style identique au panneau Tâches natif avec chronologie horizontale dépliable et défilable |
| **Onglet de détail** | Barre latérale droite | Bascule graphe/liste, réglage à chaud modèle/sandbox/concurrence, étapes, événements, artefacts, code source, questions et `hole()` |
| **6 types d'artefacts** | Détail → Artefacts | `file`, `markdown`, `chart`, `table`, `metrics` et `board` (jusqu'à 32 ID et 16 versions par exécution) |
| **Découverte de modèles à la demande** | `ListModels` / `WorkflowModels` + Paramètres | N'injecte pas les modèles disponibles à l'avance dans le contexte ; le modèle interroge en lecture seule les modèles actifs, niveaux de raisonnement, `[current]` et notes via `ListModels`, et met à jour les préférences via `WorkflowModels` ou Paramètres |

<img alt="04" src="../assets/route-04.svg" width="100%" />

## Intégration

`dsh-workflow` s'intègre librement avec [`dsh-sidebar-chat`](https://github.com/DDNdles/dsh-sidebar-chat) **sans dépendance stricte** :

- **Avec `dsh-sidebar-chat`** : Cliquer sur un sous-agent appelle `globalThis.__DSH_SIDEBAR_CHAT__.openSession(...)` pour ouvrir son historique natif complet en lecture seule.
- **Sans `dsh-sidebar-chat`** : Les sous-agents restent en affichage seul (non cliquables) tandis que les fonctions principales restent intactes.

<img alt="05" src="../assets/route-05.svg" width="100%" />

## Structure du dépôt

```text
dsh-workflow/
├── src/
│   ├── client/                   # UI : cartes, dock de saisie, Spine/Timeline, détail, sélecteur de modèle, Paramètres
│   ├── core/                     # Calcul de concurrence et utilitaires
│   ├── driver/                   # Pilote de sous-agents DSH et gouverneur de concurrence
│   └── host/                     # Entrée Cordis, 10 outils modèle (dont ListModels / WorkflowModels), approbations et journal SQLite
├── vendor/zcode/                 # Compilateur, runtime et modèle visuel de workflows dynamiques
├── skills/dynamic-workflows/     # Spécification intégrée SKILL.md
├── locale/                       # 8 langues DSH (zh / en / ja / de / es / fr / pt / ru)
├── docs/                         # Pages de détail et aperçus SVG
├── specs/parity.json             # Instantané gelé des contrats
├── scripts/                      # build / verify / check-parity / install-profile / verify-profile
└── tests/                        # 20 suites (509 tests unitaires et d'intégration)
```

<details>
<summary>Afficher les 10 outils exposés au modèle</summary>

| Outil | Rôle |
| --- | --- |
| `CreateWorkflow` | Compile un `script` ou `path` en TypeScript strict, demande confirmation et lance le workflow en arrière-plan |
| `AmendWorkflow` | Révise un `run_id` en réutilisant le cache des acteurs inchangés ou ajuste `max_concurrency` à chaud |
| `FillWorkflowHole` | Injecte un corps TypeScript dans un `hole()` en attente et reprend l'exécution |
| `GetWorkflowRun` | Retourne résumé, tokens, phases, sous-agents, questions, trous, artefacts et résultat |
| `ListWorkflowRuns` | Liste les exécutions de l'espace de travail courant sur l'ensemble des sessions |
| `ResumeWorkflowRun` | Reprend une exécution arrêtée (non `superseded`) |
| `ResolveWorkflowQuestion` | Répond à une question `escalate` d'un sous-agent actif |
| `EvalWorkflowSnippet` | Évalue de manière synchrone un extrait TypeScript sans sous-agent |
| `ListModels` | Consultation en lecture seule sans argument (alignée sur ZCode) : liste les modèles configurés en direct, `reasoningLevels`, `contextWindow`, `[current]` et notes à la demande sans pré-injection dans le contexte |
| `WorkflowModels` | Enregistre ou met à jour le guide de routage (`routing_guide`) et les notes par modèle (`model_notes`), ou filtre par fournisseur |

</details>
