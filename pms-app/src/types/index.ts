// ─────────────────────────────────────────────
// 사용자 역할
// ─────────────────────────────────────────────
export type UserRole =
  | 'MEMBER'       // 일반 팀원
  | 'TEAM_LEAD'    // 팀장
  | 'EXECUTIVE'    // 조직담당 임원
  | 'CEO';         // 최고관리자
  // HR관리자는 별도 isHrAdmin 플래그로 표현 — 어떤 역할과도 조합 가능

// ─────────────────────────────────────────────
// 조직
// ─────────────────────────────────────────────
export interface Organization {
  id: string;
  name: string;
  type: 'COMPANY' | 'DIVISION' | 'HEADQUARTERS' | 'TEAM';
  parentId: string | null;
  leaderId: string | null;   // 팀장 또는 임원 userId
  /** 표시 순서 (작은 값이 먼저). 부문/공장(DIVISION)에 주로 사용. 미설정 시 0 또는 무한대로 취급. */
  displayOrder?: number;
  /** 조직평가 단위 — 부문(DIVISION)은 자동 평가 단위이며, 일부 본부(HEADQUARTERS)를 부문처럼
   *  조직평가 대상으로 지정할 때 체크. 조직관리에서 설정. */
  isEvalUnit?: boolean;
  /**
   * 간편평가 — 특별한 목표를 잡기 어려운 조직(예: 비서실)을 표준 평가 대신 간편평가로 운영한다. (2026-12-28)
   * 조직관리에서 본부·팀에 체크하며, 체크한 조직과 그 아래 조직의 팀원·팀장에게 적용된다.
   * 대상자는 핵심목표·주간업무보고 대신 '업무목표계획서'를 쓰고, 승인(·연말 평가)은 소속 조직에서
   * 이 조직까지의 책임자가 차례대로 한다. 판정은 lib/simple-eval.ts 한곳에서 한다.
   */
  isSimpleEval?: boolean;
  /** 간편평가 구분별 가중치(%) — 과제평가 / 일반업무. 합 100. 없으면 양식 기본값(20 / 80). */
  simpleEvalWeights?: { task: number; general: number };
  /**
   * 보관(soft-archive) 시각. 과거 연도 데이터(목표·평가 등)가 참조하는 조직은
   * 삭제해도 doc 을 보존하여 과거 화면에서 조직명이 깨지지 않게 한다.
   * 설정되면 활성 조직 목록·트리·배정 드롭다운에서는 제외하되, 이름 해석에는 계속 사용.
   */
  archivedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

// ─────────────────────────────────────────────
// 사용자
// ─────────────────────────────────────────────
export interface User {
  id: string;               // Firebase Auth UID
  email: string;
  name: string;
  role: UserRole;
  organizationId: string;   // 소속 팀/부문 ID
  position?: string;        // 직책
  hireDate?: string;        // 입사일 (YYYY-MM-DD)
  rank?: string;            // 직급 (예: 사원, 주임, 대리, 과장...)
  photoURL?: string;
  isActive: boolean;
  // 계정이 활성화된 이력이 있는지. 초대 수락·직접 등록 시 true 로 설정.
  // - isActive=true: 활성
  // - isActive=false && wasActivated=true: 비활성화(과거 활성→차단)
  // - isActive=false && wasActivated!==true: 초대 대기
  wasActivated?: boolean;
  /**
   * 휴직 처리 — 사용자 관리에서 HR 이 켜고 끈다(휴직 처리/복직 처리). 켜져 있는 동안 인사평가 대상에서 제외된다
   * (자기평가 제출·등급 추천·등급 배정·평가 단위 확정 인원·조직별 평가 인원). 계정·목표·주간업무는 그대로다.
   * 판정은 lib/eval-exclusion.ts 한곳에서 한다. (2026-12-24)
   */
  isOnLeave?: boolean;
  /** 휴직·복직 처리 시각과 처리자 — 누가 언제 바꿨는지 남긴다 */
  leaveChangedAt?: Date;
  leaveChangedBy?: string;
  isHrAdmin?: boolean;      // HR 관리자 권한 (역할과 독립적으로 부여)
  isHrMaster?: boolean;     // HR 마스터 권한 (마스터 전용 기능: 평가이력관리·등급설정·권한부여·백업, HR 권한 계정·최고관리자 계정의 비밀번호 초기화·삭제). 마스터=true 면 isHrAdmin 도 자동 true.
  /**
   * CEO Viewer 권한 — CEO 가 보는 모든 화면 read 가능, 모든 write·확정 차단.
   *  - 각자대표 보좌·내부감사·회장 모니터링 등 read-only 모니터링 용도.
   *  - role 과 독립적으로 부여 (예: 팀원 + isCeoViewer).
   *  - 평가 등급 확정·조직 등급 변경 등 권한 없음.
   *  - (2026-12-24) 이 표시가 있으면 최고관리자(role CEO) 자격의 쓰기가 화면·서버·보안 규칙 모두에서 막힌다
   *    — 판정은 lib/ceo-viewer.ts(isCeoWriter), 규칙 isCeoWriter(). 표시가 없거나 정확히 false 일 때만 쓰기 자격을 인정한다.
   *  - 자료 읽기는 role 이 CEO 인 계정에서만 최고관리자 범위로 열린다(표시만으로는 규칙·서버의 읽기 범위가 넓어지지 않는다).
   */
  isCeoViewer?: boolean;
  isActingLead?: boolean;   // 팀장대행 — role === TEAM_LEAD 인 경우에만 유효, 정식 팀장은 false/undefined
  // 비밀번호 최종 변경 시각 — 90일 경과 시 변경 권장 배너 노출 (강제 X).
  // 값이 없으면 createdAt 으로 대체.
  passwordChangedAt?: Date;
  /** 초기 비밀번호 상태 — 서버(비밀번호 초기화·직접 등록)가 true 로 표시. 로그인하면 비밀번호를 바꿀 때까지 화면 사용이 막힌다. */
  mustChangePassword?: boolean;
  /** 중복로그인 방지 — 마지막 로그인 세션 ID. 다른 기기에서 로그인하면 갱신되어 이전 기기는 자동 로그아웃. */
  activeSessionId?: string;
  /** 알림 이메일 수신 여부 — 본인이 헤더 메뉴에서 on/off. 기본 false(비활성). (v0.9.3) */
  emailNotificationsEnabled?: boolean;
  /** 내부 관리 플래그(M) — 표시범위 잠금(systemSettings.viewScopeLocked) ON 시 해당 인원과 기록을 전 화면에서 숨김.
   *  라벨은 중립적으로 'M'만 노출. 삭제가 아니라 노출 제어(복원 가능). (v0.9.4) */
  viewTag?: boolean;
  createdAt: Date;
  updatedAt: Date;
}

// ─────────────────────────────────────────────
// 목표 상태
// ─────────────────────────────────────────────
export type GoalStatus =
  | 'DRAFT'
  | 'PENDING_APPROVAL'
  | 'LEAD_APPROVED'
  | 'APPROVED'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'PENDING_MODIFY'
  | 'PENDING_ABANDON'
  | 'REJECTED'
  | 'ABANDONED';

export type GoalType = 'TASK' | 'GENERAL';
export type TaskCategory = 'TEAM_LINKED' | 'PERSONAL';
export type GeneralType = 'MAJOR' | 'OTHER';
export type Importance = 'HIGH' | 'MEDIUM' | 'LOW';
export type PromotionStatus = 'NONE' | 'PENDING' | 'APPROVED' | 'REJECTED';

// ─────────────────────────────────────────────
// 목표
// ─────────────────────────────────────────────
export interface Goal {
  id: string;
  userId: string;
  organizationId: string;
  cycleYear: number;            // 평가 연도 (e.g. 2026)

  /** 성과지표(KPI) — 목표 달성을 측정할 지표 목록(선택). 작성 시 직접 입력하거나 AI 추천을 채택. (v0.9.2) */
  kpis?: string[];

  // 공동 수행자 (collaborator) — userId 와 함께 목표 owner 로 인정. 임원 최종 승인(APPROVED) 후
  // 해당 인원에게도 목표 목록·대시보드 카운트에 표시됨. 본인(userId) 은 포함하지 않음.
  collaboratorIds?: string[];
  // 연관 조직 — owner 의 organizationId + collaborator 들의 organizationId 합집합 (denormalized).
  // 팀 목표·전사 업무추진현황 등 조직 단위 조회에서 공동 수행자의 소속 조직에서도 노출되도록 사용.
  relatedOrgIds?: string[];

  // 사용자 삭제로 인한 이관 기록 (v0.76)
  // previousOwnerId/Name/transferredAt: 영구 보존 (이관업무 분류 + audit 용도)
  // needsReassignment: 수행자 재지정이 필요한 상태 (재지정 완료 시 false)
  previousOwnerId?: string;
  previousOwnerName?: string;
  transferredAt?: Date;
  needsReassignment?: boolean;

  // 수정요청 보관 필드.
  //   modifyRequestedBy: 변경 요청자
  //   pendingOwnerId/Name/OrgId: 수행자 변경 예정 — 최종 승인 시 userId 로 승격. 회수·반려 시 단순 제거.
  //   pendingCollaboratorIds: 공동수행자 변경 예정 — 최종 승인 시 collaboratorIds 로 적용.
  //   (deprecated) reassignFromId/Name/OrgId: 구버전 즉시전환 방식의 잔여 필드 — 호환을 위해 읽기만 지원.
  modifyRequestedBy?: string;
  pendingOwnerId?: string;
  pendingOwnerName?: string;
  pendingOwnerOrgId?: string;
  pendingCollaboratorIds?: string[];
  reassignFromId?: string;
  reassignFromName?: string;
  reassignFromOrgId?: string;
  /** 수정요청 직전 상태 스냅샷 — 회수·반려 시 원복용. 변경 가능한 필드 (title/description/dueDate/isConfidential 등) */
  modifySnapshot?: {
    title?: string;
    description?: string;
    dueDate?: Date;
    isConfidential?: boolean;
    collaboratorIds?: string[];
    relatedOrgIds?: string[];
    weight?: number | null;
    kpis?: unknown[];
    /** 수정요청 직전의 승인 기록 (leadApprovedBy 등) — 반려·회수 시 복원 */
    approval?: Record<string, unknown>;
  };

  // 공통
  goalType?: GoalType;
  title: string;
  description: string;
  dueDate: Date;
  status: GoalStatus;
  progress: number;   // 0~100
  /** 대내외비 표시 — 전사 업무추진현황 등 외부 노출 화면에서 제목/내용 마스킹 */
  isConfidential?: boolean;

  // 과제업무(TASK) 전용
  taskCategory?: TaskCategory;
  linkedOrgGoalId?: string;
  linkedOrgGoalTitle?: string;
  weight?: number;             // (legacy) owner 가중치 % — weights 미설정 시 fallback
  weights?: Record<string, number>; // 사람별 가중치 % (userId→%). 공동 목표에서 참여자마다 다른 기여도. 각자 본인 핵심목표 합 100%.
  weeklyOrder?: number;        // 주간업무보고 핵심업무 영역에서의 골 블록 표시 순서(오름차순). 미설정 시 기존 순서.

  // 일반업무(GENERAL) 전용
  generalType?: GeneralType;
  importance?: Importance;      // 기타업무(OTHER)만
  requestPromotion?: boolean;   // 주요업무(MAJOR) → 과제업무 반영요청
  promotionStatus?: PromotionStatus;

  // 승인 정보 (조직 계층별)
  leadApprovedBy?: string;    // 팀장 1차 승인
  leadApprovedAt?: Date;
  hqApprovedBy?: string;      // 본부장 2차 승인 (본부 조직이 있는 경우)
  hqApprovedAt?: Date;
  approvedBy?: string;        // 임원(부문) 승인 — 상위조직 있으면 중간 단계, 없으면 최종
  approvedAt?: Date;
  // 상위임원(TOP_EXEC) 승인 — 부문 위에 상위조직(DIVISION)이 있을 때만. 최종 승인 단계. (v0.9.3)
  topApprovedBy?: string;
  topApprovedAt?: Date;
  rejectedReason?: string;

  // 포기 승인 정보 (목표 승인 필드와 분리)
  abandonLeadApprovedBy?: string;   // 팀장 포기 1차 승인
  abandonLeadApprovedAt?: Date;
  abandonExecApprovedBy?: string;   // 임원(부문) 포기 승인 — 상위조직 있으면 중간 단계 (v0.9.3)
  abandonExecApprovedAt?: Date;
  abandonTopApprovedBy?: string;    // 상위임원 포기 최종 승인 (v0.9.3)
  abandonTopApprovedAt?: Date;

  // 완료 승인 정보 (초기 목표 승인 필드와 분리 — leadApprovedBy 등은 최초 등록 승인용)
  completionLeadApprovedBy?: string;   // 팀장 완료 1차 확인
  completionLeadApprovedAt?: Date;
  completionHqApprovedBy?: string;     // 본부장 완료 2차 확인
  completionHqApprovedAt?: Date;
  completionExecApprovedBy?: string;   // 임원(부문) 완료 확인 — 상위조직 있으면 중간 단계
  completionExecApprovedAt?: Date;
  completionTopApprovedBy?: string;    // 상위임원 완료 최종 확인 (v0.9.3)
  completionTopApprovedAt?: Date;
  /** 완료(COMPLETED) 전환 시각 — 전사 업무추진현황 '완료 항목' 신규 배지(확인 전) 판정용 */
  completedAt?: Date;

  // 본인 휴지통 표시 — 설정 시 본인의 My 목표 목록에서는 숨김, 팀장·임원은 계속 확인 가능
  trashedAt?: Date;

  // 소프트 삭제(인사평가 기록 보존용) — 본인 화면(휴지통 포함)에서는 완전히 숨김
  // 단, 평가 페이지(팀원평가·평가등급확정)에서는 인사평가 자료로 계속 표시
  softDeletedAt?: Date;

  // 조직 변경 등 시스템 자동 이관에 의한 포기 — 본인 의사가 아님
  //   - 평가 화면에는 "포기 확정"으로 표시되지 않음 (자동 이관 제외)
  //   - 본인이 휴지통에서 복구 가능 (일반 포기 확정과 달리)
  autoAbandonedByOrgChange?: boolean;

  createdAt: Date;
  updatedAt: Date;
}

// ─────────────────────────────────────────────
// 목표 이력 (변경 로그)
// ─────────────────────────────────────────────
/** 변경 이력 — 항목별 이전/변경 값 스냅샷 */
export interface GoalFieldChanges {
  title?: { from: string; to: string };
  description?: { from: string; to: string };
  dueDate?: { from: string; to: string };           // ISO yyyy-MM-dd
  progress?: { from: number; to: number };
  ownerId?: { from: string; to: string };           // 수행자 userId
  collaboratorIds?: { from: string[]; to: string[] };  // 공동수행자
  isConfidential?: { from: boolean; to: boolean };  // 대내외비 토글
}

export interface GoalHistory {
  id: string;
  goalId: string;
  changedBy: string;            // userId
  changeType: 'CREATED' | 'UPDATED' | 'STATUS_CHANGED' | 'APPROVED' | 'REJECTED' | 'OWNER_REASSIGNED' | 'OWNER_TRANSFERRED';
  previousStatus?: GoalStatus;
  newStatus?: GoalStatus;
  comment?: string;
  /** 변경된 항목 스냅샷 (수정 상신 시 채워짐) */
  fieldChanges?: GoalFieldChanges;
  /** 상신/요청 의견 (승인 요청, 완료 요청, 포기 요청, 수정 요청 등에서 사용자가 적은 의견) */
  submitComment?: string;
  createdAt: Date;
}

// ─────────────────────────────────────────────
// 진행상황 업데이트
// ─────────────────────────────────────────────
export interface ProgressUpdate {
  id: string;
  goalId: string;
  userId: string;
  progress: number;   // 0~100
  comment: string;
  createdAt: Date;
  /** 주간업무보고에서 역류 생성된 진행 이력의 주차 태그 (주간↔목표 통합 v0.x) */
  weekNumber?: number;
  weekYear?: number;
}

// ─────────────────────────────────────────────
// 1on1 (채팅 Q&A 형식)
// ─────────────────────────────────────────────
export interface OneOnOne {
  id: string;
  leaderId: string;              // 팀장 userId
  memberId: string;              // 팀원 userId
  organizationId: string;
  title?: string;                // 대화 주제 (선택)
  lastMessageAt?: Date;          // 마지막 메시지 시각 (목록 정렬용)
  lastMessagePreview?: string;   // 마지막 메시지 미리보기
  // 본인 화면에서만 숨김 (상대방은 별도로 숨겨야 함)
  // 양쪽 모두 hidden 이어도 데이터는 보존 (감사·이력 목적)
  hiddenFor?: string[];          // userId 목록
  createdAt: Date;
  updatedAt: Date;
}

export interface OneOnOneQuestion {
  id: string;
  askerId: string;       // 질문자 (팀원 또는 팀장)
  question: string;      // 질문 내용
  answer?: string;       // 답변 내용
  answeredBy?: string;   // 답변자 userId
  answeredAt?: Date;
  createdAt: Date;
  hiddenFor?: string[];  // 삭제(숨김) 처리한 userId 목록
}

// ─────────────────────────────────────────────
// 평가 등급
// ─────────────────────────────────────────────
export type EvaluationGrade = 'A' | 'B' | 'C' | 'D' | 'E';

// ─────────────────────────────────────────────
// 자기평가 (팀원이 완료된 목표별 작성)
// ─────────────────────────────────────────────
export interface SelfEvalGoalEntry {
  goalId: string;
  goalTitle: string;
  comment: string;  // 종합 의견 (v0.75~)
  /** 자기평가 점수 0~100 (v0.9.2 자기평가 분리) */
  score?: number;
  /** 환산 가중치 % 스냅샷 — 핵심목표는 개인 합100% × 80% 비율 (표시·기록용) */
  weight?: number;
  // 구버전 호환 (v0.75 미만에서 작성된 데이터) — 신규 입력은 모두 comment 에 저장
  good?: string;    // (legacy) 잘된 점
  regret?: string;  // (legacy) 아쉬운 점
}

export type SelfEvalStatus = 'DRAFT' | 'SUBMITTED';

export interface SelfEvaluation {
  id: string;               // `${userId}_${year}`
  userId: string;
  cycleYear: number;
  /** 저장 시점 사용자 조직 — viewableBy 다년도 정확도를 위해 박아둠 (v0.9.1+). 과거 doc 은 없을 수 있음. */
  organizationId?: string;
  goalEvals: SelfEvalGoalEntry[];
  /** 주요 일반업무(주간 별표) 자기평가 — v0.9.2 자기평가 분리 */
  generalEvals?: GeneralWorkEval[];
  /** 참여 혁신활동 자기평가(서술만) — v0.9.2 */
  innovationEvals?: InnovationEval[];
  /** 포기 확정된 핵심목표 (배지·제목만 — 점수/가중치 없음). 평가 참고용 표기. */
  abandonedGoals?: { goalId: string; goalTitle: string }[];
  status: SelfEvalStatus;
  submittedAt?: Date;
  // 제출 후 수정 요청 (육성면담서와 동일): 평가 확정 전까지 개인이 HR에 수정 허가 요청 → 승인 시 DRAFT 로 재개방
  editRequestPending?: boolean;
  editRequestReason?: string;
  editRequestedAt?: Date;
  editRequestApprovedBy?: string;
  editRequestApprovedAt?: Date;
  /** 가시성 ACL — 본인 + 조직 트리 상위 리더 userId 목록.
   *  v0.9.1 부터 평가 저장 시 자동 계산되어 Firestore 규칙의 read 권한 검증에 사용. */
  viewableBy?: string[];
  createdAt: Date;
  updatedAt: Date;
}

// ─────────────────────────────────────────────
// 조직 평가 결과 (CEO 지정)
// ─────────────────────────────────────────────
export interface OrganizationEvaluation {
  id: string;
  organizationId: string;
  cycleYear: number;
  grade: EvaluationGrade;
  uploadedBy: string;       // CEO userId
  approvedBy?: string;
  approvedAt?: Date;
  status: 'DRAFT' | 'PENDING_APPROVAL' | 'APPROVED';
  createdAt: Date;
  updatedAt: Date;
}

// ─────────────────────────────────────────────
// 개인 인사평가 쿼터 설정 (조직등급 → 개인등급 비율)
// ─────────────────────────────────────────────
export interface GradeQuota {
  orgGrade: EvaluationGrade;
  memberGrade: EvaluationGrade;
  count: number;
}

// ─────────────────────────────────────────────
// 개인 인사평가
// 흐름: NOT_STARTED → SELF_SUBMITTED → LEAD_REVIEWED → EXEC_CONFIRMED → PUBLISHED
// ─────────────────────────────────────────────
export type IndividualEvalStatus =
  | 'NOT_STARTED'
  | 'SELF_SUBMITTED'    // 팀원 자기평가 제출
  | 'LEAD_REVIEWED'     // 팀장 의견 제출
  | 'HQ_REVIEWED'       // 본부장 2차 의견 제출 (본부 단계 있을 때, v0.75)
  | 'EXEC_CONFIRMED'    // 임원 등급 확정
  | 'PUBLISHED';        // 팀원 공개

export interface IndividualEvaluation {
  id: string;
  userId: string;
  organizationId: string;
  cycleYear: number;

  leadGrade?: EvaluationGrade;     // 팀장 의견 등급
  leadComment?: string;            // 팀장 의견 내용
  leadSubmittedBy?: string;        // 팀장 userId
  leadSubmittedAt?: Date;

  // 본부장 2차 의견 (v0.75) — 본부 단계 있을 때만 사용
  hqGrade?: EvaluationGrade;       // 본부장 의견 등급
  hqComment?: string;              // 본부장 의견 내용
  hqReviewedBy?: string;           // 본부장 userId
  hqReviewedAt?: Date;

  execGrade?: EvaluationGrade;     // 임원 확정 등급(평가단위에서 배정된 등급 — 본부 확정/최종 확정 공통)
  execComment?: string;            // 임원 의견
  execConfirmedBy?: string;        // 최종 확정한 임원 userId (부문 임원 또는 단일레벨 확정자)
  execConfirmedAt?: Date;

  // 2단계 확정(본부가 평가단위인 경우) — 본부 임원의 1차 '본부 확정'(status=HQ_REVIEWED) 표식.
  // 부문 임원의 '최종 확정'(status=EXEC_CONFIRMED)까지 되어야 공개 가능.
  unitConfirmedBy?: string;        // 본부 확정한 본부 임원 userId
  unitConfirmedAt?: Date;
  // 부문 임원의 '수정요청'(반려) — status 를 LEAD_REVIEWED 로 되돌리고 의견 전달.
  reviseComment?: string;
  reviseBy?: string;
  reviseAt?: Date;

  status: IndividualEvalStatus;
  /** 가시성 ACL — 본인 + 조직 트리 상위 리더 userId 목록.
   *  v0.9.1 부터 저장 시 자동 계산. Firestore 규칙 read 권한 검증에 사용. */
  viewableBy?: string[];
  createdAt: Date;
  updatedAt: Date;
}

// ─────────────────────────────────────────────
// 연간 목표 (회사 / 조직)
// ─────────────────────────────────────────────
export interface AnnualGoalItem {
  id: string;
  /** @deprecated v0.9 이전 단일 텍스트. 신규는 subject + detail 사용 */
  content?: string;
  /** 주제 — 크고 볼드로 표시 */
  subject?: string;
  /** 세부전략 — 상대적으로 작고 일반 폰트, 줄바꿈 보존 (whitespace-pre-wrap) */
  detail?: string;
}

export interface AnnualGoal {
  id: string;
  type: 'company' | 'org';
  year: number;
  organizationId?: string;   // org 타입일 때만
  content: string;            // legacy 단일 목표 (호환성 유지)
  items?: AnnualGoalItem[];   // 복수 목표 (v0.75+)
  updatedBy: string;
  updatedAt: Date;
}

// ─────────────────────────────────────────────
// 혁신활동 (HR 입력, 전사 공유) - SmartProject / TDS
// ─────────────────────────────────────────────
export type InnovationActivityType = 'SMART_PROJECT' | 'TDS';
// DROPPED: 혁신활동이 실패/중단으로 종료된 사례 — 기록용. 승진·성과 집계에서 제외된다.
export type InnovationActivityStatus = 'IN_PROGRESS' | 'COMPLETED' | 'DROPPED';

export interface InnovationActivity {
  id: string;
  type: InnovationActivityType;
  name: string;                  // 프로젝트명 / TDS명
  isConfidential: boolean;       // 대내외비 — 제목 CONFIDENTIAL 로 마스킹
  status: InnovationActivityStatus;
  year: number;
  // SMART_PROJECT
  /** @deprecated pmIds 사용 — 구버전 단일 PM 호환용 */
  pmId?: string;
  pmIds?: string[];          // 복수 PM 지원 (v0.77)
  memberIds?: string[];
  // TDS
  /** @deprecated performerIds 사용 — 구버전 단일 수행자 호환용 */
  performerId?: string;
  performerIds?: string[];   // 복수 수행자 지원 (v0.77)
  instructorId?: string;
  createdBy: string;             // HR 사용자 id
  createdAt: Date;
  updatedAt: Date;
}

// ─────────────────────────────────────────────
// 마일리지 (임원 제외)
// ─────────────────────────────────────────────
export type MileageEntryType = 'TDS' | 'SMART_PROJECT';
export type MileageEntrySubtype = 'SUBMIT' | 'INSTRUCT' | 'PM' | 'MEMBER';

export interface MileageEntry {
  id: string;
  type: MileageEntryType;       // TDS | SMART_PROJECT
  subtype: MileageEntrySubtype; // TDS: SUBMIT/INSTRUCT, SMART_PROJECT: PM/MEMBER
  subject: string;              // 주제명
  points: number;               // 지급 마일리지
  createdAt: Date;
}

export interface Mileage {
  id: string;          // userId와 동일 (document ID)
  userId: string;
  organizationId: string;
  points: number;             // 총 마일리지 점수 (필수, 직접 입력 - 변동없음)
  entries?: MileageEntry[];   // 마일리지 지급 내역 (v0.75 신설)
  // ─── legacy 필드 (v0.75 이전) — 호환성을 위해 유지하되 신규 입력 화면에서는 사용 X
  submitTds?: number;
  instructTds?: number;
  memo?: string;
  updatedBy: string;   // HR관리자 userId
  updatedAt: Date;
}

// ─────────────────────────────────────────────
// 사용자 초대
// ─────────────────────────────────────────────
export interface Invitation {
  id: string;          // 초대 토큰 (document ID)
  userId: string;      // 대상 사용자 Firestore ID (Firebase Auth UID, 초대 수락 전은 빈 문자열)
  email: string;
  name: string;
  role: UserRole;
  organizationId?: string;
  position?: string;
  expiresAt: Date;
  usedAt?: Date;
  createdBy: string;   // HR관리자 userId
  createdAt: Date;
}

// ─────────────────────────────────────────────
// 부문/공장 등급 변경 이력 (등급을 지정·변경할 때마다 기록 — 2026-12-24부터 HR 마스터만 변경)
// ─────────────────────────────────────────────
export interface OrgGradeHistory {
  id: string;
  organizationId: string;       // DIVISION 또는 HEADQUARTERS id
  cycleYear: number;
  grade: EvaluationGrade;
  previousGrade?: EvaluationGrade;
  assignedBy: string;           // CEO userId
  comment?: string;
  createdAt: Date;
}

// ─────────────────────────────────────────────
// 부문/공장별 개인 등급 쿼터 (HR_ADMIN 확정)
// ─────────────────────────────────────────────
export interface DivisionGradeQuota {
  id: string;                   // `${orgId}_${year}`
  organizationId: string;
  cycleYear: number;
  orgGrade: EvaluationGrade;    // 확정 시점의 조직 등급 스냅샷
  totalMembers: number;         // 확정 시점의 산하 전체 팀원 수
  quotaA: number;
  quotaB: number;
  quotaC: number;
  quotaD: number;
  quotaE: number;
  status: 'DRAFT' | 'CONFIRMED';
  confirmedBy?: string;         // HR_ADMIN userId
  confirmedAt?: Date;
  updatedBy: string;
  updatedAt: Date;
}

// ─────────────────────────────────────────────
// 육성면담서
// ─────────────────────────────────────────────

export type JobRequestType = 'EXPAND' | 'REDUCE' | 'CHANGE' | 'RELOCATE' | 'SATISFIED';
export type MentoringFormStatus = 'DRAFT' | 'SUBMITTED';

// 육성면담서 ↔ 자기평가 통합(v0.9): '당해년도 주요 업무실적' 자기평가 항목
export interface GeneralWorkEval {
  id: string;       // 주간보고 별표 항목 id (또는 uuid)
  title: string;    // 일반업무 제목 (주간 별표에서 가져옴)
  comment: string;  // 본인 자기평가 (자유 서술)
  /** 자기평가 점수 0~100 (v0.9.2) */
  score?: number;
  /** 환산 가중치 % 스냅샷 — 일반업무 총 20%를 항목수로 균등 배분 */
  weight?: number;
}
export interface InnovationEval {
  activityId: string;
  name: string;
  type?: InnovationActivityType;  // 스마트프로젝트(SMART_PROJECT) / TDS 구분 — 평가화면 배지 표시용
  comment: string;  // 본인 자기평가 (자유 서술)
  /** TDS 지시자(수행자 아님) — 서술 없이 '(지시)' 표시만 */
  instructed?: boolean;
}

/** 교육수강현황 항목 (육성면담서 직무정보) */
export interface EducationEntry {
  type: '법정' | '일반직무';   // 교육 종류
  name: string;                // 교육명
}

export interface MentoringForm {
  id: string;               // `${userId}_${year}`
  userId: string;
  organizationId: string;
  cycleYear: number;

  // 기본 정보
  interviewDate: string;    // 면담일 (YYYY-MM-DD)
  interviewerName: string;  // 면담자 이름

  // 직무 정보
  currentPosition: string;  // 직위/직책
  mainDuties: string;       // 주요담당업무
  promotionDate: string;    // 현 직위 승진일
  certifications: string;   // 직무관련 보유자격증
  educationHistory?: EducationEntry[];  // 교육수강현황 (법정/일반직무 + 교육명)
  achievements: string;     // (deprecated v0.9) 당해년도 주요업적 — 폼 UI 제거, 하위호환 위해 필드 보존

  // 경력개발 계획
  careerPlan: string;       // 희망 Position 및 경력개발 방향

  // 당해년도 주요 업무실적 (자기평가 통합 v0.9) — 작성자 자기평가
  goalEvals?: SelfEvalGoalEntry[];      // 완료 핵심목표
  generalEvals?: GeneralWorkEval[];     // 주요 일반업무(주간 별표)
  innovationEvals?: InnovationEval[];   // 참여 혁신업무

  // 직무 요청사항
  jobRequest: JobRequestType;
  jobRequestReason: string;         // ①② 이유
  desiredJob1: string;              // 희망 직무 1순위
  desiredJob2: string;              // 희망 직무 2순위
  jobChangeReason: string;          // 직무 변경 희망 이유
  desiredLocation1: string;         // 희망 근무지 1순위
  desiredLocation2: string;         // 희망 근무지 2순위
  locationChangeReason: string;     // 근무지 변경 희망 이유

  // 종합의견
  selfOpinion: string;              // 작성자 종합의견
  interviewerOpinion: string;       // 면담자 종합의견

  status: MentoringFormStatus;
  submittedAt?: Date;
  // 제출 후 수정 요청 (A4): HR이 승인하기 전까지 폼은 SUBMITTED 상태로 잠금 유지
  editRequestPending?: boolean;
  editRequestReason?: string;
  editRequestedAt?: Date;
  editRequestApprovedBy?: string;   // HR userId (감사용 — 마지막 승인자)
  editRequestApprovedAt?: Date;
  /** 가시성 ACL — v0.9.1 */
  viewableBy?: string[];
  createdAt: Date;
  updatedAt: Date;
}

// ─────────────────────────────────────────────
// 연말 인사평가 (평가 카테고리)
// ─────────────────────────────────────────────

// 과제업무별 세부요약
export interface TaskSummaryEntry {
  goalId: string;
  goalTitle: string;
  summary: string; // 본인이 작성하는 세부요약
}

export type YearEndEvalStatus = 'DRAFT' | 'SUBMITTED';

export interface YearEndEval {
  id: string;               // `${userId}_${year}`
  userId: string;
  organizationId: string;
  cycleYear: number;
  taskSummaries: TaskSummaryEntry[]; // 과제업무 세부요약 목록
  status: YearEndEvalStatus;
  submittedAt?: Date;
  /** 가시성 ACL — v0.9.1 */
  viewableBy?: string[];
  createdAt: Date;
  updatedAt: Date;
}

// ─────────────────────────────────────────────
// 간편평가 — 업무목표계획서 (2026-12-28)
//  간편평가 조직(Organization.isSimpleEval)의 팀원·팀장이 연초에 쓰는 한 장짜리 계획서.
//  문서는 서버(/api/simple-eval/plan)만 읽고 쓴다 — 화면은 서버가 내려준 내용만 본다.
// ─────────────────────────────────────────────
/** 구분 — 과제평가 / 일반업무 */
export type SimplePlanSection = 'TASK' | 'GENERAL';

export interface SimplePlanItem {
  id: string;
  section: SimplePlanSection;
  /** 목표(평가)항목 */
  title: string;
  /** 가중치(%) — 정수. 구분별 합이 구분 가중치와 같아야 승인 요청할 수 있다 */
  weight: number;
  /** 달성목표 세부내용 */
  detail: string;
  /** 추진 일정 */
  schedule: string;
}

/** 작성 중 → 승인 요청 중 → 확정 / 반려 */
export type SimplePlanStatus = 'DRAFT' | 'PENDING' | 'APPROVED' | 'REJECTED';

/** 승인 기록 — 어느 조직의 책임자 단계에서 누가 승인했는지 */
export interface SimplePlanApproval {
  orgId: string;
  /** 단계 호칭(팀장·실장 등) — 승인 당시 표기 */
  label: string;
  by: string;
  byName: string;
  at: Date;
}

export interface SimplePlanEvent {
  type: 'SUBMITTED' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN' | 'REOPENED'
    // 연말 실적·평가 — 실적 제출 / 실적 회수 / 실적 반려 / 평가 제출 / 평가 수정 시작
    | 'RESULT_SUBMITTED' | 'RESULT_WITHDRAWN' | 'RESULT_RETURNED' | 'SCORED' | 'SCORE_REOPENED';
  by: string;
  byName: string;
  at: Date;
  /** 승인·반려 단계 호칭 */
  label?: string;
  /** 반려 사유 등 */
  note?: string;
}

export interface SimpleEvalSheet {
  id: string;               // `${userId}_${year}`
  userId: string;
  cycleYear: number;
  /** 저장 시점의 소속 조직 */
  organizationId: string;
  /** 저장 시점의 간편평가 지정 조직 */
  rootOrgId: string;
  /** 저장 시점의 구분별 가중치(%) */
  sectionWeights: { task: number; general: number };
  items: SimplePlanItem[];
  status: SimplePlanStatus;
  /** 이번 승인 요청에서 받은 승인(아래 단계부터). 회수·반려·수정 시 비운다 */
  approvals: SimplePlanApproval[];
  rejection?: { orgId: string; label: string; by: string; byName: string; at: Date; reason: string } | null;
  submittedAt?: Date | null;
  approvedAt?: Date | null;
  /** 진행 이력(최근 것만 보관) */
  history?: SimplePlanEvent[];
  /** 연말 실적·평가(세부 실적 내역) — 계획서가 확정된 뒤에 붙는다 */
  review?: SimpleReview | null;
  createdAt: Date;
  updatedAt: Date;
}

// ── 간편평가 — 연말 세부 실적 내역과 평가 (2026-12-29) ──
//  확정된 계획서 항목마다 본인이 실적 내용과 본인 점수를 적어 제출하고, 팀장 → 실장이 차례로 항목별 점수를 준다.
//  점수는 그 항목의 가중치가 만점이다(가중치 20% → 20점 만점). 합계가 100점 만점 총점.
/** 실적 한 줄 — 계획서 항목 하나에 대한 실적 내용과 본인 점수 */
export interface SimpleReviewEntry {
  /** SimplePlanItem.id */
  itemId: string;
  /** 실적 내용 */
  content: string;
  /** 본인 점수(0 ~ 그 항목의 가중치, 정수). 아직 적지 않았으면 null */
  selfScore: number | null;
}

/** 평가 점수 한 줄 — 계획서 항목 하나에 대한 평가자 점수 */
export interface SimpleScoreItem {
  itemId: string;
  /** 0 ~ 그 항목의 가중치, 정수. 아직 적지 않았으면 null(임시저장) */
  score: number | null;
}

/** 평가자 한 사람이 제출한 평가 — 어느 조직의 책임자 단계에서 누가 평가했는지 */
export interface SimpleReviewScore {
  orgId: string;
  /** 단계 호칭(팀장·실장 등) — 평가 당시 표기 */
  label: string;
  by: string;
  byName: string;
  at: Date;
  items: SimpleScoreItem[];
  /** 평가 의견(선택) */
  comment: string;
}

/** 작성 중 → 제출(평가 진행) → 완료 / 반려(본인이 고쳐 다시 제출) */
export type SimpleReviewStatus = 'DRAFT' | 'SUBMITTED' | 'RETURNED' | 'DONE';

export interface SimpleReview {
  status: SimpleReviewStatus;
  entries: SimpleReviewEntry[];
  submittedAt?: Date | null;
  /** 마지막 단계 평가까지 끝난 때. 위에 평가자가 없는 사람은 제출한 때 */
  completedAt?: Date | null;
  returned?: { orgId: string; label: string; by: string; byName: string; at: Date; reason: string } | null;
  /** 제출된 평가 — 아래 단계부터 차례대로 */
  scores: SimpleReviewScore[];
  /** 평가자 임시저장 — 조직 id 별. 반려되면 그때까지 제출된 평가도 여기로 옮겨 둔다(다시 평가할 때 미리 채움) */
  drafts?: Record<string, { by: string; items: SimpleScoreItem[]; comment: string; at: Date }>;
}

// ─────────────────────────────────────────────
// 공지사항
// ─────────────────────────────────────────────
// ─────────────────────────────────────────────
// 감사 로그 (HR 마스터 보안 액션 추적)
// ─────────────────────────────────────────────
export type AuditLogAction =
  | 'HR_ROLE_GRANT'      // HR 관리자/마스터 권한 부여
  | 'HR_ROLE_REVOKE'     // HR 권한 제거
  | 'PASSWORD_RESET'     // 비밀번호 초기화
  | 'BACKUP_CREATE'      // 백업 생성
  | 'BACKUP_DOWNLOAD'    // 백업 다운로드
  | 'BACKUP_DELETE'      // 백업 삭제
  | 'BACKUP_RESTORE'     // 백업 복원 (전체 덮어쓰기)
  | 'BACKUP_FAILED'      // 백업 실패 (자동 감지 — D-4)
  | 'USER_DELETE'        // 사용자 삭제
  | 'USER_REGISTER'      // 로그인 계정 등록 — 직접 등록(HR)·초대 수락(본인). 초대 대기 중 지정된 책임자 자리가 새 계정으로 옮겨지면 함께 적는다 (서버 기록)
  | 'USER_LEAVE_CHANGE'  // 휴직·복직 처리 (인사평가 대상 제외/복귀)
  | 'SIMPLE_EVAL_CHANGE' // 조직의 간편평가 지정·해제·구분 가중치 변경 (조직 관리)
  | 'EVAL_GRADE_CHANGE'  // 평가 등급 변경 — 핵심 확정 이벤트 (D-3)
  | 'EVAL_ORG_MOVE'      // 평가 문서(개인평가·자기평가·육성면담서)의 소속 조직 이전 — 열람 범위가 바뀐다 (서버 기록)
  | 'READ_ANOMALY_DETECTED'  // 평가 데이터 대량 read 이상 탐지
  | 'PRIVILEGE_CHANGE_DETECTED'  // 사용자 역할·HR 권한·조직 책임자 변경 감지 (자동 스캔)
  | 'AI_EVAL_SUMMARY'    // AI 성과 요약·순위 생성 (인사평가 데이터 AI 처리)
  | 'AI_EVAL_CRITERIA_UPDATE'  // AI 평가기준 수정 (HR마스터)
  | 'YEAR_LOCK'          // 연도 확정(읽기 전용 전환)
  | 'YEAR_UNLOCK';       // 연도 확정 해제(편집 재개방)

export interface AuditLog {
  id: string;
  action: AuditLogAction;
  actorId: string;       // 행위자 userId (HR 마스터 등)
  actorName: string;
  targetId?: string;     // 대상 userId (해당되는 경우)
  targetName?: string;
  details?: string;      // 추가 컨텍스트 (변경 전후 등)
  createdAt: Date;
}

export interface Announcement {
  id: string;
  title: string;
  content: string;
  authorId: string;
  authorName: string;
  isPinned: boolean;
  /** 게시 종료일 (지나면 getAnnouncements 호출 시 자동 삭제). 미설정 시 무기한 */
  expiresAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

// ─────────────────────────────────────────────
// 포상 이력
// ─────────────────────────────────────────────
export interface Award {
  id: string;
  userId: string;
  title: string;          // 포상명 (예: 우수사원상)
  description?: string;   // 내용
  awardDate: string;      // YYYY-MM-DD
  grantedBy: string;      // 수여자 userId
  createdAt: Date;
  updatedAt: Date;
}

// ─────────────────────────────────────────────
// 근태현황 (연도별 개인 지각·결근 — HR 입력)
// ─────────────────────────────────────────────
export interface Attendance {
  id: string;             // `${userId}_${year}`
  userId: string;
  organizationId: string;
  year: number;
  latenessCount: number;  // 지각 횟수
  absenceCount: number;   // 결근 횟수
  updatedBy?: string;     // 입력한 HR userId — 서버가 HR·최고관리자에게만 내려준다(평가자·본인에게는 없음)
  updatedAt: Date;
}

// ─────────────────────────────────────────────
// 평가 사이클
// ─────────────────────────────────────────────
// v0.75: 평가기간 관리(/admin/evaluation-period) 의 startDate/endDate 와 통합.
//        목표 수립 시작/마감 필드는 더 이상 사용하지 않음.
export interface EvaluationCycle {
  id: string;
  year: number;
  evalStartDate: Date;       // 평가 시작
  evalEndDate: Date;         // 평가 마감
  isActive: boolean;
  createdAt: Date;
  // 구버전 호환 (사용하지 않음, 일부 코드 호환을 위해 optional 로 유지)
  goalStartDate?: Date;
  goalEndDate?: Date;
}


// ─────────────────────────────────────────────
// 알림
// ─────────────────────────────────────────────
export type NotificationType =
  | 'GOAL_APPROVED' | 'GOAL_LEAD_APPROVED' | 'GOAL_REJECTED'
  | 'ABANDON_APPROVED' | 'ABANDON_LEAD_APPROVED' | 'ABANDON_REJECTED'
  | 'COMPLETION_APPROVED' | 'COMPLETION_REJECTED'
  | 'GOAL_SUBMITTED' | 'COMPLETION_REQUESTED' | 'ABANDON_REQUESTED'
  | 'SIMPLE_PLAN_SUBMITTED' // 간편평가 업무목표계획서 승인 요청 → 다음 승인자
  | 'SIMPLE_PLAN_APPROVED'  // 간편평가 업무목표계획서 확정 → 작성자
  | 'SIMPLE_PLAN_REJECTED'  // 간편평가 업무목표계획서 반려 → 작성자
  | 'SIMPLE_RESULT_SUBMITTED' // 간편평가 세부 실적 내역 제출·평가 차례 → 다음 평가자
  | 'SIMPLE_RESULT_RETURNED'  // 간편평가 세부 실적 내역 반려 → 작성자
  | 'GOAL_COMMENT'        // 핵심목표 진행 코멘트 (v0.75)
  | 'WEEKLY_TASK_COMMENT' // 주간업무 팀 코멘트 (v0.75)
  | 'WEEKLY_TASK_SUBMITTED' // 주간업무보고 저장 → 조직 임원에게 알림
  | 'WEEKLY_REPORT_READY'   // 월요일 위클리 리포트 생성 완료 → 임원에게 알림
  | 'ONEONONE_MESSAGE'    // 1on1 새 메시지/질문 (v0.75)
  | 'EVALUATION_PUBLISHED' // 평가결과 공개 (v0.75)
  | 'MENTORING_EDIT_REQUESTED'  // 육성면담서 수정 요청 (개인 → HR)
  | 'MENTORING_EDIT_APPROVED'   // HR 가 수정 허가 (HR → 개인)
  | 'MENTORING_EDIT_REJECTED'   // HR 가 수정 거절 (HR → 개인)
  | 'SELF_EVAL_SUBMITTED'       // 자기평가 제출 → 상위 검토자
  | 'SELF_EVAL_EDIT_REQUESTED'  // 자기평가 수정 요청 (개인 → HR)
  | 'SELF_EVAL_EDIT_APPROVED'   // HR 가 자기평가 수정 허가 (HR → 개인)
  | 'SELF_EVAL_EDIT_REJECTED'   // HR 가 자기평가 수정 거절 (HR → 개인)
  | 'EVAL_LEAD_REVIEWED'        // 팀장 1차 의견 제출 → 본부장 또는 임원
  | 'EVAL_HQ_REVIEWED'          // 본부장 2차 의견 제출 → 임원
  | 'EVAL_REVISE_REQUESTED'     // 부문 임원이 본부 확정에 대해 수정요청 → 본부 임원
  | 'MENTORING_SUBMITTED'       // 육성면담서 제출 → 상위 검토자
  | 'SECURITY_READ_ANOMALY'     // 평가 데이터 대량 read 이상 탐지 → HR 마스터
  | 'SECURITY_PRIVILEGE_CHANGE' // 사용자 역할·HR 권한·조직 책임자 변경 감지 → HR 마스터
  | 'BACKUP_FAILED';            // 백업 실패 → HR 마스터

export type NotificationCategory = 'GOAL' | 'WEEKLY_TASK' | 'ONEONONE' | 'EVALUATION' | 'MENTORING' | 'SECURITY';

export interface AppNotification {
  id: string;
  userId: string;          // 수신자
  type: NotificationType;
  category: NotificationCategory; // 도메인 (사이드바 그룹·아이콘용)
  title: string;           // 알림 제목 (예: 목표 제목, 주간업무 N주차 등)
  message: string;         // 알림 본문
  link: string;            // 클릭 시 이동할 경로 (예: /goals/{id}, /oneon1/{id})
  read: boolean;
  createdAt: Date;
  // 구버전 호환 (v0.75 미만) — 신규 알림은 모두 link 사용
  goalId?: string;
  goalTitle?: string;
}

// ─────────────────────────────────────────────
// 업무관리 (주간 실적 보고)
// ─────────────────────────────────────────────
export type WeeklyTaskStatus   = 'PLANNED' | 'IN_PROGRESS' | 'DONE';
export type WeeklyTaskCategory = 'CORE' | 'GENERAL' | 'MEETING' | 'TRAINING' | 'OTHER';

export interface WeeklyTaskItem {
  id: string;                  // crypto.randomUUID()
  category: WeeklyTaskCategory;
  title: string;               // 업무명
  content: string;             // 업무 상세 내용
  result: string;              // 실적 / 결과 (PLANNED 상태에서는 미사용)
  achievement: number;         // 달성률 0~100
  status: WeeklyTaskStatus;
}

export interface LeadCommentEntry {
  id: string;
  text: string;
  authorId: string;
  authorName: string;
  createdAt: Date;
  editedAt?: Date;   // v0.76 A2: 수정된 코멘트 표시용
}

export interface SimpleTaskItem {
  id: string;
  title: string;
  content: string;
  important?: boolean;   // 중요(별표) 표시 — 인사평가 주간업무 카드에서 강조 (v0.76)
  /** 이월 마커 — 이전 주 willDo 에서 자동 이월된 hasDone 항목의 원본 item.id */
  carriedFromId?: string;
  /** 이월 당시 원문 — 다음 주에서 이 항목을 수정했는지 판별(수정한 항목은 지난 주 재저장 시 덮어쓰지 않음) */
  carriedBase?: { title: string; content: string };
  /** 핵심업무목표 연계 — 이 항목이 속한 Goal id. 없으면 '일반업무'. (주간↔목표 통합 v0.x) */
  goalId?: string;
  /** 입력자 — 팀 공유 주간보고에서 이 항목을 작성한 사용자 (v0.9 팀공유 개편) */
  authorId?: string;
  /** 입력자 표시명 (denormalized) — 없으면 WeeklyTask.userId 를 작성자로 간주(레거시) */
  authorName?: string;
  /** 실적 참여 인원 — 핵심업무(목표연동) 실적 항목에서 이 업무에 참여한 수행자 userId 목록.
   *  AI 성과요약 시 작성자뿐 아니라 참여자의 실적으로도 집계하기 위함. (v0.9.2) */
  participantIds?: string[];
  /** 이 일반업무를 '본인의 주요 일반업무'로 지정한 팀장 userId 목록(작성자가 아닌 사람).
   *  작성자 본인의 별표는 important. 두 표시는 독립이며 연 5개 한도도 각자 센다. */
  starredBy?: string[];
}

export interface WeeklyTask {
  // v0.9 팀공유 개편: 문서 1개 = 팀(조직) 1주차. id = `${teamOrgId}_${year}_W${weekNumber}`.
  //   레거시(개인별) 문서는 id = `${userId}_${year}_W${weekNumber}` 로 공존(읽기 폴백).
  id: string;
  userId: string;              // 레거시 개인 문서 식별자 / 팀 문서에서는 미사용(빈 값 가능)
  organizationId: string;      // 팀 문서: 소유 팀(조직) id
  teamOrgId?: string;          // = organizationId 명시 별칭(팀 문서 식별·마이그레이션용)
  year: number;
  weekNumber: number;
  weekStart: Date;
  weekEnd: Date;
  items: WeeklyTaskItem[];          // 구형 포맷 (호환성 유지)
  hasDoneItems: SimpleTaskItem[];   // Has Done — 이번 주 실적
  willDoItems: SimpleTaskItem[];    // Will Do — 다음 주 계획
  summary: string;             // 이번 주 종합 의견
  leadComments: LeadCommentEntry[];  // 팀장 Comment (누적 스레드)
  /** 핵심업무목표 그룹별 이번 주 진행률(%) — { goalId: 0~100 }. 저장 시 goal.progress 로 역류. */
  goalProgress?: Record<string, number>;
  updatedAt: Date;
}

// ─────────────────────────────────────────────
// 핵심목표 가중치 배분 변경 요청 (v0.9.2) — 개인 합 100%, 직속 1인 약식 승인
// ─────────────────────────────────────────────
export type WeightChangeStatus = 'PENDING' | 'APPROVED' | 'REJECTED';
export interface WeightChangeRequest {
  id: string;                 // `${userId}_${year}`
  userId: string;
  userName?: string;
  organizationId?: string;
  cycleYear: number;
  before: Record<string, number>;   // goalId → 이전 가중치 %
  after: Record<string, number>;    // goalId → 제안 가중치 % (합 100)
  titles?: Record<string, string>;  // goalId → 목표명 (표시용 스냅샷)
  status: WeightChangeStatus;
  approverId?: string;        // 직속 승인자 1인
  requestedAt: Date;
  decidedBy?: string;
  decidedAt?: Date;
  comment?: string;           // 반려 사유 등
  createdAt: Date;
  updatedAt: Date;
}
