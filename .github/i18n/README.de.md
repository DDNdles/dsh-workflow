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
  <strong>Deutsch</strong> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.fr.md">Français</a> ·
  <a href="README.pt.md">Português</a> ·
  <a href="README.ru.md">Русский</a>
</p>
<p>
  <a href="#architektur">01 Architektur</a> &nbsp;&nbsp;
  <a href="#installation--nutzung">02 Installation</a> &nbsp;&nbsp;
  <a href="#funktionen--ui">03 Funktionen &amp; UI</a> &nbsp;&nbsp;
  <a href="#integration">04 Integration</a> &nbsp;&nbsp;
  <a href="#repository-struktur">05 Repository</a> &nbsp;&nbsp;
</p>
</div>

**Typisierte, dauerhafte Multi-Agenten-Workflows für DeepSeek Harness (DSH).** Erstellen Sie direkt im Chat über `/workflow` und den integrierten `dynamic-workflows`-Skill strikt geprüfte TypeScript-Orchestrierungsskripte – inklusive parallelem Subagenten-Fan-out, `channel()`-Streaming-Pipelines, Vorab-Bestätigungskarten, Live-Phasen-Zeitachsen, Artefakten und nativer Einstellungsintegration.

<p align="center">
  <img alt="Vorschau der Benutzeroberfläche für Dynamische Workflows" src="../../docs/preview.svg" width="100%" />
</p>

> **Designgrenzen & Hinweise**: Workflows sind **flüchtig und gesprächsbezogen** (keine permanente Zusatzseite in der linken Seitenleiste), alle Optionen liegen in den nativen DSH-Einstellungen und das Plugin benötigt keine offiziellen Agent Teams. Compiler und Laufzeit basieren auf ZCode-Dynamic-Workflows; siehe [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md) und [LICENSE](../../LICENSE).

<img alt="01" src="../assets/route-01.svg" width="100%" />

## Architektur

| Schicht | Kernkomponenten | Aufgabe |
| --- | --- | --- |
| **Erstellung** | `/workflow`-Befehl + `dynamic-workflows`-Skill | Leitet das Modell beim Entwurf der Subagenten-Topologie und beim Schreiben strenger TypeScript-Skripte (inline oder `.dsh/workflow-drafts/`) |
| **Compiler & Laufzeit** | `vendor/zcode` + `src/driver/dsh.ts` | Prüft `agent()`, `phase()`, `channel()`, `future()`, `hole()`, `files`/`git`/`world.run` und `artifact.*` mit TypeScript 5.9 und steuert parallele Subagenten |
| **Dauerhaftes Journal** | SQLite WAL (`~/.dsh/dsh-workflow/journal.sqlite`) | Speichert Phasen, Knoten, Artefakte, Rückfragen und Lücken über Neustarts hinweg mit Cache-Wiederverwendung (`AmendWorkflow`) und Fortsetzen (`ResumeWorkflowRun`) |
| **Native UI** | Chat-Karten + Composer-Dock + Detail-Tab rechts + Einstellungen | Topologie prüfen, horizontale Zeitachse scrollen sowie Modell, Parallelität und Sandbox-Rechte direkt im Chat anpassen |

<img alt="02" src="../assets/route-02.svg" width="100%" />

## Installation & Nutzung

### Voraussetzungen

| Abhängigkeit | Anforderung | Hinweise |
| --- | --- | --- |
| <img alt="DSH" src="../assets/logo-dsh.png" width="16" height="16" align="absmiddle" /> DeepSeek Harness | `>= 0.2.2-rc.1 < 0.3.0` | Kompatibel mit CLI, Web und Desktop |
| Node.js | `>= 24.0.0` | Nutzt eingebautes `node:sqlite` und natives ESM |
| [`dsh-sidebar-chat`](https://github.com/DDNdles/dsh-sidebar-chat) (empfohlen) | `>= 0.1.0` | Öffnet angeklickte Workflow-Subagenten in einem nativen schreibgeschützten Seitenleisten-Tab |

### Plugin installieren

Laden Sie `dsh-workflow-0.1.6.tgz` aus den [Releases](https://github.com/DDNdles/dsh-workflow/releases) herunter oder bauen Sie das Paket selbst:

```bash
git clone https://github.com/DDNdles/dsh-workflow.git
cd dsh-workflow
npm install
node scripts/verify.mjs
npm pack --pack-destination ~/.dsh/plugin-cache
```

**Option 1: CLI- / Web-Profil**

```bash
dsh plugin --profile web add ~/.dsh/plugin-cache/dsh-workflow-0.1.6.tgz
node scripts/verify-profile.mjs --profile web
```

**Option 2: Desktop-Client**

Installieren Sie die `.tgz`-Datei über **Einstellungen → Plugins → Aus Datei installieren** oder über die gebündelte Desktop-CLI und starten Sie die App neu:

```powershell
& "$env:LOCALAPPDATA\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop add "$env:USERPROFILE\.dsh\plugin-cache\dsh-workflow-0.1.6.tgz"
node scripts/verify-profile.mjs --profile desktop
```

Nach dem Neustart:
1. Unter **Einstellungen → Dynamische Workflows** lassen sich Auslösemodus, Bestätigungsregel, Standard-Sandbox und Standardmodell konfigurieren.
2. Geben Sie `/workflow <Aufgabe>` im Chat ein, prüfen Sie die Phasenübersicht und starten Sie den Lauf.

<img alt="03" src="../assets/route-03.svg" width="100%" />

## Funktionen & UI

| Bereich / Funktion | Position | Beschreibung |
| --- | --- | --- |
| **Vorab-Bestätigungskarte** | Chatverlauf | Zeigt Phasen- und Subagenten-Graph mit Modell-Auswahl, Sandbox-Rechten, Parallelitätsregler und Änderungsfeedback vor dem Start |
| **Phasen-Liste (Spine)** | Chatverlauf | Scharfe SVG-Statuspunkte, durchgehende vertikale Linie und rechtsbündige Subagenten-Badges; ein Klick öffnet die Subagenten-Sitzung |
| **Kompaktes Zeitachsen-Dock** | Über Eingabefeld | Im identischen Stil des nativen Aufgaben-Docks mit ausklappbarer, horizontal scrollbarer Live-Zeitachse |
| **Laufdetail-Tab** | Rechte Seitenleiste | Wechsel zwischen Graph und Liste, Live-Änderung von Modell/Rechten/Parallelität, Schritte, Ereignisse, Artefakte, Quellcode, Rückfragen und `hole()`-Editor |
| **6 Artefakt-Typen** | Detail → Artefakte | `file`, `markdown`, `chart`, `table`, `metrics` und `board` (bis zu 32 IDs und 16 Versionen je Lauf) |
| **On-Demand-Modellabfrage** | `ListModels` / `WorkflowModels` + Einstellungen | Injiziert verfügbare Modelle nicht vorab in den Kontext; das Modell fragt Live-Modelle, Reasoning-Stufen, `[current]` und Notizen bei Bedarf per `ListModels` ab und pflegt Routing-Präferenzen über `WorkflowModels` oder Einstellungen |

<img alt="04" src="../assets/route-04.svg" width="100%" />

## Integration

`dsh-workflow` arbeitet **ohne harte Startabhängigkeit** mit [`dsh-sidebar-chat`](https://github.com/DDNdles/dsh-sidebar-chat) zusammen:

- **Mit `dsh-sidebar-chat`**: Ein Klick auf einen Subagenten ruft `globalThis.__DSH_SIDEBAR_CHAT__.openSession({ sessionId, parentSessionId, title, mode: 'unknown' })` auf und zeigt den vollständigen nativen Verlauf ohne Eingabefeld.
- **Ohne `dsh-sidebar-chat`**: Subagenten-Einträge bleiben nicht klickbar (reine Anzeige), während alle Kernfunktionen normal laufen.

<img alt="05" src="../assets/route-05.svg" width="100%" />

## Repository-Struktur

```text
dsh-workflow/
├── src/
│   ├── client/                   # UI: Chat-Karten, Composer-Dock, Spine/Timeline, Laufdetail, Modellwahl, Einstellungen
│   ├── core/                     # Parallelitätsberechnung und Hilfsfunktionen
│   ├── driver/                   # DSH-Subagenten-Treiber, Concurrency-Governor und Event-Bridge
│   └── host/                     # Cordis-Einstieg, 10 Modell-Tools (inkl. ListModels / WorkflowModels), Genehmigungslogik, SQLite-Journal
├── vendor/zcode/                 # Gebündelter Workflow-Compiler, Laufzeit und Darstellungsmodell
├── skills/dynamic-workflows/     # Integrierte Spezifikation SKILL.md
├── locale/                       # 8 DSH-UI-Sprachen (zh / en / ja / de / es / fr / pt / ru)
├── docs/                         # Plugin-Detailseiten und SVG-Vorschauen
├── specs/parity.json             # Eingefrorener Vertrags-Snapshot
├── scripts/                      # build / verify / check-parity / install-profile / verify-profile
└── tests/                        # 20 Testsuiten (509 Tests)
```

<details>
<summary>Alle 10 Modell-Tools anzeigen</summary>

| Tool | Zweck |
| --- | --- |
| `CreateWorkflow` | Kompiliert `script` oder `path` streng typisiert, holt Bestätigung ein und startet den Workflow im Hintergrund |
| `AmendWorkflow` | Passt einen bestehenden Lauf unter Wiederverwendung unveränderter Ergebnisse an oder ändert `max_concurrency` live |
| `FillWorkflowHole` | Füllt eine wartende `hole()`-Stelle mit TypeScript-Code und setzt den Lauf fort |
| `GetWorkflowRun` | Liefert Zusammenfassung, Token-Verbrauch, Phasen, Subagenten, offene Fragen, Lücken, Artefakte und Ergebnis |
| `ListWorkflowRuns` | Listet Workflow-Läufe des aktuellen Arbeitsbereichs sitzungsübergreifend auf |
| `ResumeWorkflowRun` | Setzt einen gestoppten (nicht `superseded`) Workflow-Lauf fort |
| `ResolveWorkflowQuestion` | Beantwortet eine aktive `escalate`-Rückfrage eines Subagenten |
| `EvalWorkflowSnippet` | Führt ein kurzes TypeScript-Snippet ohne Subagenten synchron aus |
| `ListModels` | ZCode-konforme schreibgeschützte Katalogabfrage ohne Parameter: liefert konfigurierte Modelle, `reasoningLevels`, `contextWindow`, `[current]` und Notizen erst bei Bedarf |
| `WorkflowModels` | Speichert oder aktualisiert Routing-Präferenzen (`routing_guide`) und Modellnotizen (`model_notes`) oder filtert nach Provider |

</details>
