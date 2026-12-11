import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { WebSocket } from 'ws';

/**
 * 바깥 접속 입구 (HB-61).
 * 시험에서는 입구를 127.0.0.1의 빈 포트에 열고, 공용 Caddy 대신 시험이 그 입구로 요청한다.
 */
const TOKEN = 'test-token';
const ORIGIN = 'https://hub.example.test';
process.env.HUB_TOKEN = TOKEN;
process.env.HUB_CLAUDE_HOME = mkdtempSync(join(tmpdir(), 'hub-claude-'));
process.env.HUB_DATABASE_URL = process.env.HUB_TEST_DATABASE_URL || 'postgres://hub:hub@127.0.0.1:5434/hub_test';
process.env.HUB_EDGE_LISTEN = '127.0.0.1:0';
process.env.HUB_EDGE_PEERS = '127.0.0.1';
process.env.HUB_EDGE_ORIGINS = ORIGIN;
const webDist = mkdtempSync(join(tmpdir(), 'hub-web-'));
mkdirSync(join(webDist, 'assets'));
writeFileSync(join(webDist, 'index.html'), '<!doctype html><div id="root"></div>');
process.env.HUB_WEB_DIST = webDist;

// 환경변수를 먼저 정한 뒤 불러와야 설정에 반영된다.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { AppModule } = require('../src/app.module');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { configureApp } = require('../src/bootstrap');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { EdgeListener } = require('../src/common/edge');

describe('바깥 접속 입구 (HB-61)', () => {
  let app: NestExpressApplication;
  /** 맥 안 주소(127.0.0.1:빈 포트) */
  let local: ReturnType<typeof request>;
  /** 바깥 입구 주소. 공용 Caddy가 넘겨주는 곳 */
  let edge: ReturnType<typeof request>;
  let edgePort: number;
  const auth = { 'X-Hub-Token': TOKEN };
  const PASSWORD = 'correct-horse-battery';
  const cookieOf = (res: request.Response) => (res.headers['set-cookie'] as unknown as string[])[0].split(';')[0];
  /** 공용 Caddy처럼 실제 접속 IP를 X-Forwarded-For 끝에 붙인 바깥 로그인 */
  const edgeLogin = (password: string, ip = '203.0.113.10') => edge.post('/api/auth/login').set('X-Forwarded-For', `198.51.100.99, ${ip}`).send({ password });

  beforeAll(async () => {
    const reset = new DataSource({ type: 'postgres', url: process.env.HUB_DATABASE_URL });
    await reset.initialize();
    await reset.query('DROP SCHEMA IF EXISTS pgboss CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await reset.destroy();

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bodyParser: false });
    configureApp(app);
    await app.listen(0, '127.0.0.1');
    local = request(app.getHttpServer());
    edgePort = app.get(EdgeListener).address()!.port;
    edge = request(`http://127.0.0.1:${edgePort}`);
  });

  afterAll(async () => {
    await app.close();
  });

  it('바깥에서는 Hub 토큰을 받지 않는다 (맥 안에서는 그대로 받는다)', async () => {
    await local.get('/api/apps').set(auth).expect(200);
    const res = await edge.get('/api/apps').set(auth).expect(401);
    expect(res.body.error.message).toContain('비밀번호로 로그인');
    expect((await edge.get('/api/auth/me').set(auth).expect(200)).body).toEqual({ loggedIn: false, passwordSet: false });
    // MCP도 토큰으로만 쓰므로 바깥에서는 닿지 않는다
    await edge.post('/mcp').set(auth).send({}).expect(401);
  });

  it('비밀번호를 정하기 전에는 바깥 로그인을 받지 않는다 (토큰 로그인도 안 됨)', async () => {
    const res = await edgeLogin(TOKEN).expect(403);
    expect(res.body.error.message).toContain('비밀번호를 먼저 정해야');
  });

  it('비밀번호는 12자 이상만 정할 수 있다', async () => {
    await local.put('/api/auth/password').set(auth).send({ password: 'short-11chr' }).expect(400);
    await local.put('/api/auth/password').set(auth).send({ password: PASSWORD }).expect(204);
  });

  it('바깥 로그인 쿠키는 Secure이고, 바꾸는 요청은 바깥 주소에서 온 것만 받는다', async () => {
    const res = await edgeLogin(PASSWORD).expect(200);
    expect(res.headers['set-cookie'][0]).toContain('HttpOnly; SameSite=Strict; Path=/; Secure; Max-Age=2592000');
    const cookie = cookieOf(res);
    await edge.get('/api/apps').set('Cookie', cookie).expect(200);
    await edge.post('/api/apps').set('Cookie', cookie).set('Origin', 'https://evil.example').send({ code: 'EG', name: '바깥' }).expect(403);
    // Host를 따라 만든 http 주소도 바깥에서는 받지 않는다
    await edge.post('/api/apps').set('Cookie', cookie).set('Host', 'hub.example.test').set('Origin', 'http://hub.example.test').send({ code: 'EG', name: '바깥' }).expect(403);
    await edge.post('/api/apps').set('Cookie', cookie).set('Origin', ORIGIN).send({ code: 'EG', name: '바깥' }).expect(201);
    // 맥 안 로그인 쿠키에는 Secure를 붙이지 않는다 (http://127.0.0.1에서 저장되지 않으므로)
    const mine = await local.post('/api/auth/login').send({ password: PASSWORD }).expect(200);
    expect(mine.headers['set-cookie'][0]).not.toContain('Secure');
  });

  it('실시간 연결: 바깥은 바깥 주소에서 온 로그인 쿠키만 받는다', async () => {
    const cookie = cookieOf(await edgeLogin(PASSWORD).expect(200));
    /** 연결해 보고 열렸으면 'open', 닫혔으면 닫힌 코드 */
    const tryWs = (url: string, headers: Record<string, string>) =>
      new Promise<string | number>((resolve) => {
        const ws = new WebSocket(url, { headers });
        let opened = false;
        ws.on('open', () => {
          opened = true;
          // 서버가 받은 뒤 바로 닫지 않는지 잠깐 본다
          setTimeout(() => {
            ws.close();
            resolve('open');
          }, 100);
        });
        ws.on('close', (code) => {
          if (!opened) resolve(code);
          else if (code !== 1005 && code !== 1000) resolve(code);
        });
        ws.on('error', () => undefined);
      });
    const url = `ws://127.0.0.1:${edgePort}/ws`;
    expect(await tryWs(`${url}?token=${TOKEN}`, {})).toBe(4403);
    expect(await tryWs(`${url}?token=${TOKEN}`, { Origin: ORIGIN })).toBe(4401);
    expect(await tryWs(url, { Origin: 'https://evil.example', Cookie: cookie })).toBe(4403);
    expect(await tryWs(url, { Origin: ORIGIN, Cookie: cookie })).toBe('open');
  });

  it('잠금은 IP마다 따로 건다. 바깥에서 한 IP가 5번 틀려도 다른 IP와 맥 안은 들어온다', async () => {
    for (let i = 0; i < 4; i += 1) await edgeLogin('nope', '203.0.113.66').expect(401);
    const last = await edgeLogin('nope', '203.0.113.66').expect(429);
    expect(last.body.error.message).toContain('10분');
    await edgeLogin(PASSWORD, '203.0.113.66').expect(429);
    await edgeLogin(PASSWORD, '203.0.113.77').expect(200);
    await local.post('/api/auth/login').send({ password: PASSWORD }).expect(200);
  });

  it('바깥에서 여러 IP로 많이 틀리면 바깥 로그인만 막고, 맥 안은 그대로 들어온다', async () => {
    let blocked: request.Response | null = null;
    for (let i = 0; i < 40 && !blocked; i += 1) {
      const res = await edgeLogin('nope', `192.0.2.${i}`);
      if (res.status === 429) blocked = res;
      else expect(res.status).toBe(401);
    }
    expect(blocked?.body.error.message).toContain('바깥 로그인');
    await edgeLogin(PASSWORD, '192.0.2.200').expect(429);
    await local.post('/api/auth/login').send({ password: PASSWORD }).expect(200);
  });
});
