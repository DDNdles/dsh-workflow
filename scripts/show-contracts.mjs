import fs from 'node:fs';
const data = JSON.parse(fs.readFileSync('.research/contracts.json', 'utf8'));
for (const key of process.argv.slice(2)) {
  const value = data[key];
  console.log(key);
  if (value?.service) {
    console.log(value.service.methods.map((method) => method.signature).join('\n'));
    for (const type of value.referencedTypes ?? []) {
      if (/^(SubagentActivation|SubagentRequest|Agent$|AgentCreate|AgentResume|PtcRunRequest|PtcRunSpec|CommandInvocation|ToolExecution|SessionEvent|FileSystem|LlmProvider|LlmRequest|HomePaths)/.test(type.name)) console.log(type.declaration);
    }
  } else console.log(JSON.stringify(value, null, 2));
}
