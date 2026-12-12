import { guessAudience } from '@hub/shared';
import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * 배포 대상 칸 (HB-65). 배포가 누구에게 나갔는지 남겨, 단계 제안이 '테스트'와 '배포'를 가릴 수 있게 한다.
 *
 * 지난 스토어 배포는 메모와 환경 이름에서 대상을 짐작해 채운다(예: '비공개 테스트(Alpha)' → closed).
 * 분명한 낱말이 없으면 비워 둔다. 채운 기록은 raw.audienceBackfilled로 표시한다.
 */
export class DeployAudience1796990000000 implements MigrationInterface {
  name = 'DeployAudience1796990000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "deployments" ADD "audience" character varying(12)`);
    await q.query(`ALTER TABLE "deployments" ADD CONSTRAINT "CHK_deployments_audience" CHECK ("audience" IN ('internal', 'closed', 'public'))`);
    await q.query(
      `COMMENT ON COLUMN "deployments"."audience" IS '배포 대상: internal 내부 테스트, closed 비공개 테스트, public 공개 출시. 비우면 모름. 주로 스토어 배포에 쓴다'`,
    );

    const rows: Array<{ id: number; notes: string | null; environment: string }> = await q.query(
      `SELECT id, notes, environment FROM deployments WHERE env = 'store' AND audience IS NULL`,
    );
    for (const r of rows) {
      // 메모가 더 자세하므로 먼저 보고, 없으면 워크플로·환경 이름을 본다
      const audience = guessAudience(r.notes) ?? guessAudience(r.environment);
      if (!audience) continue;
      await q.query(`UPDATE deployments SET audience = $1, raw = raw || '{"audienceBackfilled": true}'::jsonb WHERE id = $2`, [audience, r.id]);
    }
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`UPDATE deployments SET raw = raw - 'audienceBackfilled' WHERE raw ? 'audienceBackfilled'`);
    await q.query(`ALTER TABLE "deployments" DROP CONSTRAINT "CHK_deployments_audience"`);
    await q.query(`ALTER TABLE "deployments" DROP COLUMN "audience"`);
  }
}
