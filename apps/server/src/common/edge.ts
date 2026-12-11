import { Inject, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import { createServer, type AddressInfo, type Server as NetServer, type Socket } from 'node:net';
import { HUB_CONFIG, HubConfig } from '../config/hub-config';

/**
 * 바깥 접속 입구 (HB-61).
 *
 * 브라우저 → https://hub.pixelstudiohq.com → 집 PC 공용 Caddy → Tailscale → 이 입구(맥의 Tailscale 주소) → Hub.
 * 입구는 따로 연 TCP 포트이고, 받은 연결을 Hub의 HTTP 서버에 그대로 넘긴다. 그래서 API·화면·실시간 연결이
 * 같은 코드로 돈다. 대신 입구로 들어온 소켓을 표시해 두어 가드가 '바깥 요청'을 알아본다.
 *
 * 맥 안(127.0.0.1:2424)으로 오는 요청은 지금처럼 토큰을 받는다. hook·MCP·스크립트가 쓴다.
 * 바깥 요청은 비밀번호 로그인 쿠키만 받는다. 토큰이 새어도 밖에서는 쓸 수 없다.
 */

/** 입구로 들어온 소켓. 요청의 소켓이 여기 있으면 바깥 요청이다 */
const edgeSockets = new WeakSet<Socket>();

/**
 * 바깥(공용 Caddy를 거친) 요청인지
 * @param req 들어온 요청 (HTTP 또는 실시간 연결의 업그레이드 요청)
 */
export function isEdgeRequest(req: IncomingMessage): boolean {
  return edgeSockets.has(req.socket as Socket);
}

/**
 * IPv4가 IPv6 꼴(::ffff:1.2.3.4)로 오면 IPv4로 바꾼다
 * @param ip 소켓이나 헤더에서 읽은 IP
 */
export const normalizeIp = (ip: string | undefined): string => (ip ?? '').replace(/^::ffff:/, '');

/**
 * 입구에 붙은 연결을 받을지. 공용 Caddy가 있는 PC(peers)에서 온 연결만 받는다
 * @param peers 받을 IP 목록
 * @param remote 붙은 쪽 IP (socket.remoteAddress)
 */
export function peerAllowed(peers: readonly string[], remote: string | undefined): boolean {
  const ip = normalizeIp(remote);
  return !!ip && peers.some((p) => normalizeIp(p) === ip);
}

/**
 * 요청을 보낸 사람의 IP. 로그인 잠금을 사람마다 따로 거는 데 쓴다.
 * 바깥 요청은 공용 Caddy가 붙인 X-Forwarded-For의 마지막 값(Caddy가 직접 본 IP)을 쓴다.
 * 입구는 공용 Caddy에서 온 연결만 받으므로 이 헤더를 믿을 수 있다. 맥 안 요청은 헤더를 보지 않는다.
 * @param req 들어온 요청
 */
export function clientIp(req: IncomingMessage): string {
  const socketIp = normalizeIp(req.socket.remoteAddress);
  if (!isEdgeRequest(req)) return socketIp;
  const header = req.headers['x-forwarded-for'];
  const list = (Array.isArray(header) ? header.join(',') : (header ?? '')).split(',').map((x) => x.trim()).filter(Boolean);
  return normalizeIp(list[list.length - 1]) || socketIp;
}

/**
 * 데이터를 바꾸는 요청이 Hub 화면에서 온 것인지 Origin으로 본다.
 * Origin이 없으면(같은 출처의 일부 요청, 스크립트) 통과한다. 쿠키가 SameSite=Strict라 다른 사이트 요청에는 쿠키가 실리지 않는다.
 * @param origin 요청의 Origin 헤더
 * @param host 요청의 Host 헤더
 * @param edgeOrigins 바깥 요청이면 받을 바깥 주소 목록, 맥 안 요청이면 null
 */
export function sameOrigin(origin: string | undefined, host: string | undefined, edgeOrigins: string[] | null = null): boolean {
  if (!origin) return true;
  // 바깥 요청은 정해 둔 https 주소만 받는다. 맥 안 요청은 그 요청을 받은 Hub 주소(http://127.0.0.1:2424 등)만 받는다.
  if (edgeOrigins) return edgeOrigins.includes(origin);
  return !!host && origin === `http://${host}`;
}

/** 입구를 열지 못했을 때 다시 해 보는 간격. 로그인 직후 Tailscale이 아직 주소를 받지 못했을 수 있다 */
const RETRY_MS = 30_000;

/**
 * 바깥 입구를 열고 닫는다. HUB_EDGE_LISTEN이 없으면 아무것도 하지 않는다.
 * Nest가 HTTP 서버를 만든 뒤(OnApplicationBootstrap) 열어, 받은 연결을 그 서버에 넘긴다.
 */
@Injectable()
export class EdgeListener implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('Edge');
  /** 입구 TCP 서버. 꺼져 있으면 null */
  private server: NetServer | null = null;
  /** 입구로 들어와 아직 열려 있는 연결. 끌 때 함께 끊는다(공용 Caddy가 연결을 오래 붙잡고 있어 기다리면 끄기가 늦다) */
  private readonly live = new Set<Socket>();
  /** 다시 열기 예약 */
  private retry: NodeJS.Timeout | null = null;
  /** 닫는 중이면 다시 열지 않는다 */
  private closing = false;

  constructor(
    @Inject(HUB_CONFIG) private readonly config: HubConfig,
    private readonly adapterHost: HttpAdapterHost,
  ) {}

  /** 입구가 열린 주소 (테스트에서 빈 포트를 고를 때 쓴다). 안 열렸으면 null */
  address(): AddressInfo | null {
    const a = this.server?.listening ? this.server.address() : null;
    return a && typeof a === 'object' ? a : null;
  }

  async onApplicationBootstrap(): Promise<void> {
    if (!this.config.edge) return;
    await this.open();
  }

  /** 입구를 연다. 실패하면 RETRY_MS 뒤에 다시 해 본다 */
  private async open(): Promise<void> {
    const edge = this.config.edge!;
    const http = this.adapterHost.httpAdapter.getHttpServer() as HttpServer;
    const server = createServer((socket) => {
      // 공용 Caddy가 있는 PC가 아닌 곳에서 붙으면 아무 응답 없이 끊는다.
      if (!peerAllowed(edge.peers, socket.remoteAddress)) {
        socket.destroy();
        return;
      }
      edgeSockets.add(socket);
      this.live.add(socket);
      socket.once('close', () => this.live.delete(socket));
      http.emit('connection', socket);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(edge.port, edge.host, () => {
          server.off('error', reject);
          resolve();
        });
      });
      server.on('error', (e) => this.logger.error(`바깥 입구 오류: ${(e as Error).message}`));
      this.server = server;
      const a = this.address();
      this.logger.log(`바깥 입구: ${a?.address}:${a?.port} (받는 곳 ${edge.peers.join(', ')}, 주소 ${edge.origins.join(', ')})`);
    } catch (e) {
      server.close();
      if (this.closing) return;
      this.logger.warn(`바깥 입구를 ${edge.host}:${edge.port}에 열지 못했다(${(e as Error).message}). Tailscale이 켜져 있는지 보고 ${RETRY_MS / 1000}초 뒤 다시 해 본다`);
      this.retry = setTimeout(() => void this.open(), RETRY_MS);
      this.retry.unref();
    }
  }

  /** 앱을 끌 때 입구를 닫고 남은 연결을 끊는다. HTTP 서버를 닫기 전에 불린다 */
  async onModuleDestroy(): Promise<void> {
    this.closing = true;
    if (this.retry) clearTimeout(this.retry);
    const server = this.server;
    this.server = null;
    if (!server) return;
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    for (const socket of this.live) socket.destroy();
    await closed;
  }
}
