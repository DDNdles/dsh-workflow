import React, { type ReactNode } from 'react';

export interface DshUiIconProps {
  size?: number;
  className?: string;
}

/** Matches `@deepseek-ai/dsh-client-ui-primitives` `ICON_REGULAR_STROKE`. */
export const ICON_REGULAR_STROKE = 1;

/** Matches `@deepseek-ai/dsh-client-ui-primitives` `ICON_MEDIUM_STROKE`. */
export const ICON_MEDIUM_STROKE = 1.3;

interface ArtworkProps extends DshUiIconProps {
  strokeWidth: number;
  iconId: string;
  children: ReactNode;
}

function DshUiIconFrame({
  size = 16,
  className,
  strokeWidth,
  iconId,
  children,
}: ArtworkProps): React.JSX.Element {
  return (
    <svg
      aria-hidden="true"
      className={className}
      data-icon={iconId}
      fill="none"
      height={size}
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={strokeWidth}
      viewBox="0 0 16 16"
      width={size}
      xmlns="http://www.w3.org/2000/svg"
    >
      {children}
    </svg>
  );
}

function createIconPair(glyph: string, artwork: () => ReactNode) {
  const Regular = (props: DshUiIconProps): React.JSX.Element => (
    <DshUiIconFrame {...props} iconId={`dsh-ui-${glyph}-regular`} strokeWidth={ICON_REGULAR_STROKE}>
      {artwork()}
    </DshUiIconFrame>
  );
  const Medium = (props: DshUiIconProps): React.JSX.Element => (
    <DshUiIconFrame {...props} iconId={`dsh-ui-${glyph}-medium`} strokeWidth={ICON_MEDIUM_STROKE}>
      {artwork()}
    </DshUiIconFrame>
  );
  return { Regular, Medium };
}

// 1. Trigger Mode: 模型可自动触发 (极简触发闪电)
const triggerAuto = createIconPair('trigger-auto', () => (
  <path d="M9.15 1.8L3.7 8.8H7.85L6.85 14.2L12.3 7.2H8.15L9.15 1.8Z" />
));
export const IconTriggerAutoRegular = triggerAuto.Regular;
export const IconTriggerAutoMedium = triggerAuto.Medium;

// 2. Trigger Mode: 必须命令触发 (斜杠命令按键)
const triggerCommand = createIconPair('trigger-command', () => (
  <>
    <rect height="12" rx="2.75" width="12" x="2" y="2" />
    <path d="M9.55 4.8L6.45 11.2" />
  </>
));
export const IconTriggerCommandRegular = triggerCommand.Regular;
export const IconTriggerCommandMedium = triggerCommand.Medium;

// 3. Trigger Mode: 永不触发 (极简禁用圆环)
const triggerDisabled = createIconPair('trigger-disabled', () => (
  <>
    <circle cx="8" cy="8" r="6" />
    <path d="M3.8 3.8L12.2 12.2" />
  </>
));
export const IconTriggerDisabledRegular = triggerDisabled.Regular;
export const IconTriggerDisabledMedium = triggerDisabled.Medium;

// 4. Approval Mode: 启动前询问确认 (审阅确认卡片)
const approvalAsk = createIconPair('approval-ask', () => (
  <>
    <rect height="12" rx="2.25" width="11.5" x="2.25" y="2" />
    <path d="M5 5.1H11" />
    <path d="M5.2 9.1L7.1 11L10.9 7.2" />
  </>
));
export const IconApprovalAskRegular = approvalAsk.Regular;
export const IconApprovalAskMedium = approvalAsk.Medium;

// 5. Approval Mode: 不询问 (双勾自动同意)
const approvalAuto = createIconPair('approval-auto', () => (
  <>
    <path d="M1.8 8.35L4.65 11.2L10 5.15" />
    <path d="M7.35 10L8.55 11.2L14.2 4.8" />
  </>
));
export const IconApprovalAutoRegular = approvalAuto.Regular;
export const IconApprovalAutoMedium = approvalAuto.Medium;

// 6. Subagent Model: 跟随主会话模型 (同源叠层)
const modelInherit = createIconPair('model-inherit', () => (
  <>
    <rect height="8.4" rx="2" width="8.4" x="2.25" y="5.1" />
    <path d="M5.35 5.1V4.25A2 2 0 0 1 7.35 2.25H11.75A2 2 0 0 1 13.75 4.25V8.65A2 2 0 0 1 11.75 10.65H10.65" />
  </>
));
export const IconModelInheritRegular = modelInherit.Regular;
export const IconModelInheritMedium = modelInherit.Medium;

// 7. Subagent Model: 主会话模型自选 (智选罗盘)
const modelAuto = createIconPair('model-auto', () => (
  <>
    <circle cx="8" cy="8" r="6" />
    <path d="M10.75 5.25L9.1 9.1L5.25 10.75L6.9 6.9L10.75 5.25Z" />
  </>
));
export const IconModelAutoRegular = modelAuto.Regular;
export const IconModelAutoMedium = modelAuto.Medium;

// 8. Subagent Model: 指定固定模型 (等轴测模型立方体)
const modelFixed = createIconPair('model-fixed', () => (
  <>
    <path d="M8 1.9L13.3 4.95V11.05L8 14.1L2.7 11.05V4.95L8 1.9Z" />
    <path d="M2.7 4.95L8 8L13.3 4.95" />
    <path d="M8 8V14.1" />
  </>
));
export const IconModelFixedRegular = modelFixed.Regular;
export const IconModelFixedMedium = modelFixed.Medium;
