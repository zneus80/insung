/**
 * 백업 Excel 의 시트 줄 만들기 — 백업 스냅샷(JSON)에 든 문서를 표의 줄로 바꾸는 순수 함수.
 * 화면(admin/backup 의 Excel 변환)과 시험이 함께 쓴다.
 */

/** 백업 스냅샷에 든 근태현황 문서(attendances/{사용자_연도}) */
export interface AttendanceBackupDoc {
  id?: string;
  userId?: string;
  year?: number;
  organizationId?: string;
  latenessCount?: number;
  absenceCount?: number;
  updatedBy?: string;
  updatedAt?: unknown;
}

/**
 * '근태현황' 시트 — 사람·연도마다 한 줄(지각·결근 횟수).
 *  이름·조직은 그 백업에 든 사용자·조직 목록으로 풀고, 목록에 없는 사람(삭제된 계정)은 계정 id 를 그대로 적는다.
 *  백업 Excel 은 HR 마스터 전용이라 입력한 사람도 싣는다(화면에서도 HR·최고관리자에게만 보이는 칸).
 */
export function attendanceSheetRows(
  docs: AttendanceBackupDoc[],
  userName: Record<string, string>,
  orgName: Record<string, string>,
  fmtDate: (v: unknown) => string,
): Record<string, string | number>[] {
  return docs.map(a => ({
    '대상자': userName[a.userId ?? ''] ?? a.userId ?? '',
    '연도': a.year ?? '',
    '소속': orgName[a.organizationId ?? ''] ?? '',
    '지각 횟수': typeof a.latenessCount === 'number' ? a.latenessCount : '',
    '결근 횟수': typeof a.absenceCount === 'number' ? a.absenceCount : '',
    '입력자': userName[a.updatedBy ?? ''] ?? '',
    '입력일': fmtDate(a.updatedAt),
  }));
}
