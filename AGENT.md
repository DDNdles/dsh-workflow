# AGENT

## 工作前必读

### 1.每次写记忆文件后，必须复制一份到当前工作目录下的`.memory`文件夹中，并更新索引

### 2.每次对话完成后，必须提交`git`和`github`，必须pull

## 贡献者流程（本仓库）

以上两节是用户记忆，保持原样；以下是本仓库的施工约定。

1. **工作区所有权**：本工作区（docs-operations）只拥有 `README.md`、`AGENT.md`、`specs/implementation.md`、`docs/00-sources.md`、`docs/01-dsh-analysis.md`、`docs/02-zcode-analysis.md`、`docs/03-proposal.md`、`docs/04-operations.md`。`src/`、`tests/`、`scripts/`、`locale/`、`package.json`、`specs/parity.json` 归各自工作区；需要跨区修改时写进 blockers，不要直接改别人的文件。
2. **先读契约**：`specs/implementation.md`、`docs/03-proposal.md` 的“本轮补全范围”、`docs/02-zcode-analysis.md` 的工具契约；实现前先确认 `src/host/service-api.ts` / `tool-contracts.ts` 的签名，不要靠文字约定并行开工。
3. **禁止修改** `vendor/`、`.research/`、`dist/`：`dist/` 只由构建生成，`.research/` 是只读调研快照；vendored 适配层确需修改时，先在 evidence 里证明问题属于本仓库包装代码。
4. **验证入口**：最终验收统一用 `node scripts/verify.mjs`（build → `tsc --noEmit` → `tsc -p tsconfig.test.json --noEmit` → `vitest run` → `check-parity`）。并行施工阶段不要单独跑 `npm run build`，由集成阶段统一构建；可以跑 `npx tsc --noEmit`、`npx tsc -p tsconfig.test.json --noEmit` 与所属测试。
5. **文档收口检查**：修改 README/docs 后必须通过以下三条负向检查（在仓库根执行）：
   - `! rg -n 'Official DSH Agent Teams remains enabled' specs/implementation.md`
   - `! rg -n '9 个文件 / 106|9 files / 106' docs/00-sources.md docs/03-proposal.md`
   - `! rg -n 'CreateWorkflow.*fill\?' README.md`（只扫 README；`docs/02-zcode-analysis.md` 的官方 `CreateWorkflowOutput` 形状保留 `fill?`，不在检查范围）
6. **冲突处理**：契约与实现冲突时，先改 contracts，再改实现；不要为了实现方便而私自改字段名、状态词或路径。
7. **文档与脚本对齐**：README/docs 中的命令必须能在 `package.json` 的 `scripts` 里找到；文档不写未经验证的“已通过”“完整复刻”“官方 Team 已保留”。已知未验收项与本地差异必须写在 README 的“已知未验收”或 `docs/04-operations.md`。

