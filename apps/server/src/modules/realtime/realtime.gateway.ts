import { Inject, Logger, OnModuleDestroy } from '@nestjs/common';
import { OnGatewayConnection, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import type { IncomingMessage } from 'node:http';
import { WebSocket, WebSocketServer as WsServer } from 'ws';
import { isEdgeRequest, sameOrigin } from '../../common/edge';
import { tokenMatches } from '../../common/token.guard';
import { AuthService } from '../auth/auth.service';
import { HUB_CONFIG, HubConfig } from '../../config/hub-config';
import { HubEventsService } from './hub-events.service';

/**
 * ws://127.0.0.1:2424/ws?token=... 로 붙으면 모든 Hub 이벤트를 { event, data } JSON으로 받는다.
 * 브라우저 WebSocket은 헤더를 못 넣어서 토큰은 X-Hub-Token 헤더나 token 쿼리로 받는다.
 * 바깥(공용 Caddy를 거친) 연결은 토큰을 받지 않고, 로그인 쿠키와 정해 둔 바깥 주소(Origin)에서 온 연결만 받는다 (HB-61).
 */
@WebSocketGateway({ path: '/ws' })
export class RealtimeGateway implements OnGatewayConnection, OnModuleDestroy {
  private readonly logger = new Logger('Realtime');
  private readonly off: () => void;

  @WebSocketServer()
  server: WsServer;

  constructor(
    events: HubEventsService,
    @Inject(HUB_CONFIG) private readonly config: HubConfig,
    private readonly auth: AuthService,
  ) {
    this.off = events.onAny((event, data) => this.broadcast(JSON.stringify({ event, data })));
  }

  /**
   * 연결을 받을지 정한다. 안 되면 4401(로그인 필요)이나 4403(다른 사이트)으로 닫는다
   * @param client 붙은 연결
   * @param req 업그레이드 요청
   */
  handleConnection(client: WebSocket, req: IncomingMessage): void {
    if (isEdgeRequest(req)) {
      // 바깥 연결: Origin이 꼭 있어야 하고 정해 둔 바깥 주소여야 한다. 쿠키로만 들어온다.
      const origin = req.headers.origin;
      if (!origin || !sameOrigin(origin, req.headers.host, this.config.edge?.origins ?? [])) {
        client.close(4403, 'forbidden origin');
        return;
      }
      if (!this.auth.verifyCookieHeader(req.headers.cookie)) {
        client.close(4401, 'unauthorized');
        return;
      }
      this.logger.debug(`바깥 연결: ${this.server.clients.size}개`);
      return;
    }
    const url = new URL(req.url ?? '/', 'http://localhost');
    const token = req.headers['x-hub-token'] ?? url.searchParams.get('token');
    if (!tokenMatches(this.config.token, token) && !this.auth.verifyCookieHeader(req.headers.cookie)) {
      client.close(4401, 'unauthorized');
      return;
    }
    this.logger.debug(`연결: ${this.server.clients.size}개`);
  }

  private broadcast(message: string): void {
    for (const client of this.server?.clients ?? []) {
      if (client.readyState === WebSocket.OPEN) client.send(message);
    }
  }

  onModuleDestroy(): void {
    this.off();
  }
}
