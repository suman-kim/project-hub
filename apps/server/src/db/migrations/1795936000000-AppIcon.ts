import { MigrationInterface, QueryRunner } from "typeorm";

/** 앱 아이콘: 이모지 또는 이미지 파일(~/.hub/files/) 이름. 둘 다 비면 화면은 앱 코드 글자를 보여 준다 */
export class AppIcon1795936000000 implements MigrationInterface {
    name = 'AppIcon1795936000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "apps" ADD "icon_emoji" character varying(16)`);
        await queryRunner.query(`COMMENT ON COLUMN "apps"."icon_emoji" IS '앱 아이콘 이모지. 아이콘 이미지가 없을 때 쓴다'`);
        await queryRunner.query(`ALTER TABLE "apps" ADD "icon_file" character varying(64)`);
        await queryRunner.query(`COMMENT ON COLUMN "apps"."icon_file" IS '아이콘 이미지의 ~/.hub/files/ 안 저장 이름 (<uuid><확장자>). 올리거나 저장소에서 복사한 것'`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "apps" DROP COLUMN "icon_file"`);
        await queryRunner.query(`ALTER TABLE "apps" DROP COLUMN "icon_emoji"`);
    }

}
