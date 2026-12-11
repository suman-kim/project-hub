import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * 저장소가 하나뿐인 앱에서 저장소 없이 직접 남긴 배포 기록을 그 저장소로 옮긴다 (HB-57).
 * Claude가 record_deploy에서 repo를 빼고 남겨 '최근 배포 상태' 표에 같은 저장소가 여러 줄로 갈라졌다.
 * 옮긴 기록은 raw.repoBackfilled로 표시해 두고, down에서 그것만 되돌린다.
 * 스키마는 바꾸지 않는다.
 */
export class DeployRepoBackfill1796970685000 implements MigrationInterface {
  name = 'DeployRepoBackfill1796970685000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      UPDATE deployments d
         SET repo_id = r.repo_id,
             raw = d.raw || '{"repoBackfilled": true}'::jsonb
        FROM (SELECT app_id, MIN(id) AS repo_id FROM app_repos GROUP BY app_id HAVING COUNT(*) = 1) r
       WHERE d.repo_id IS NULL AND d.app_id = r.app_id`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`UPDATE deployments SET repo_id = NULL, raw = raw - 'repoBackfilled' WHERE raw ? 'repoBackfilled'`);
  }
}
