import { loadEdgeConfig } from '../config/hub-config';
import { LoginThrottle, EDGE_MAX_FAILS, EDGE_WINDOW_MS, LOCK_MS, MAX_TRIES, lockMessage } from '../modules/auth/login-throttle';
import { normalizeIp, peerAllowed, sameOrigin } from './edge';

describe('바깥 접속 입구 (HB-61)', () => {
  describe('설정', () => {
    it('HUB_EDGE_LISTEN이 없으면 끈다', () => {
      expect(loadEdgeConfig({})).toBeNull();
    });

    it('주소·받는 곳·바깥 주소를 읽는다. 끝의 /는 뗀다', () => {
      expect(loadEdgeConfig({ HUB_EDGE_LISTEN: '100.101.50.66:2425', HUB_EDGE_PEERS: '100.92.109.34, 10.0.0.2', HUB_EDGE_ORIGINS: 'https://hub.example.com/' })).toEqual({
        host: '100.101.50.66',
        port: 2425,
        peers: ['100.92.109.34', '10.0.0.2'],
        origins: ['https://hub.example.com'],
      });
    });

    it('받는 곳이나 https 바깥 주소가 빠지면 잘못 열리지 않게 시작을 멈춘다', () => {
      expect(() => loadEdgeConfig({ HUB_EDGE_LISTEN: '100.101.50.66:2425', HUB_EDGE_ORIGINS: 'https://hub.example.com' })).toThrow('HUB_EDGE_PEERS');
      expect(() => loadEdgeConfig({ HUB_EDGE_LISTEN: '100.101.50.66:2425', HUB_EDGE_PEERS: '1.2.3.4' })).toThrow('HUB_EDGE_ORIGINS');
      expect(() => loadEdgeConfig({ HUB_EDGE_LISTEN: '100.101.50.66:2425', HUB_EDGE_PEERS: '1.2.3.4', HUB_EDGE_ORIGINS: 'http://hub.example.com' })).toThrow('https');
      expect(() => loadEdgeConfig({ HUB_EDGE_LISTEN: '2425', HUB_EDGE_PEERS: '1.2.3.4', HUB_EDGE_ORIGINS: 'https://a.b' })).toThrow('host:port');
    });
  });

  it('입구는 정해 둔 IP에서 온 연결만 받는다 (IPv6 꼴 IPv4도 같게 본다)', () => {
    expect(peerAllowed(['100.92.109.34'], '100.92.109.34')).toBe(true);
    expect(peerAllowed(['100.92.109.34'], '::ffff:100.92.109.34')).toBe(true);
    expect(peerAllowed(['100.92.109.34'], '100.92.109.35')).toBe(false);
    expect(peerAllowed(['100.92.109.34'], undefined)).toBe(false);
    expect(normalizeIp('::ffff:127.0.0.1')).toBe('127.0.0.1');
  });

  it('같은 출처: 맥 안은 요청을 받은 http 주소, 바깥은 정해 둔 https 주소만', () => {
    expect(sameOrigin(undefined, '127.0.0.1:2424')).toBe(true);
    expect(sameOrigin('http://127.0.0.1:2424', '127.0.0.1:2424')).toBe(true);
    expect(sameOrigin('https://evil.example', '127.0.0.1:2424')).toBe(false);
    const origins = ['https://hub.example.com'];
    expect(sameOrigin('https://hub.example.com', 'hub.example.com', origins)).toBe(true);
    // 바깥 요청은 Host를 따라 http 주소를 받지 않는다
    expect(sameOrigin('http://hub.example.com', 'hub.example.com', origins)).toBe(false);
    expect(sameOrigin('https://evil.example', 'hub.example.com', origins)).toBe(false);
  });
});

describe('로그인 잠금 (HB-61)', () => {
  /** 시계를 직접 움직이는 잠금 */
  const setup = () => {
    let t = 1_000_000;
    const throttle = new LoginThrottle(() => t);
    return { throttle, tick: (ms: number) => (t += ms) };
  };

  it('한 IP가 5번 틀리면 그 IP만 10분 잠그고, 다른 IP는 그대로 들어온다', () => {
    const { throttle, tick } = setup();
    for (let i = 1; i < MAX_TRIES; i += 1) expect(throttle.fail('1.1.1.1', true)).toEqual({ lock: null, left: MAX_TRIES - i });
    expect(throttle.fail('1.1.1.1', true).lock).toEqual({ kind: 'ip', ms: LOCK_MS });
    expect(throttle.lockOf('1.1.1.1', true)?.kind).toBe('ip');
    expect(throttle.lockOf('2.2.2.2', true)).toBeNull();
    expect(throttle.lockOf('127.0.0.1', false)).toBeNull();
    tick(LOCK_MS + 1);
    expect(throttle.lockOf('1.1.1.1', true)).toBeNull();
  });

  it('맞게 로그인하거나 마지막으로 틀린 지 10분이 지나면 처음부터 센다', () => {
    const { throttle, tick } = setup();
    throttle.fail('1.1.1.1', false);
    throttle.fail('1.1.1.1', false);
    throttle.succeed('1.1.1.1');
    expect(throttle.fail('1.1.1.1', false).left).toBe(MAX_TRIES - 1);
    tick(LOCK_MS + 1);
    expect(throttle.fail('1.1.1.1', false).left).toBe(MAX_TRIES - 1);
  });

  it('바깥에서 여러 IP로 한 시간에 30번 틀리면 바깥 로그인만 한 시간 막는다', () => {
    const { throttle, tick } = setup();
    for (let i = 0; i < EDGE_MAX_FAILS - 1; i += 1) expect(throttle.fail(`10.0.0.${i}`, true).lock).toBeNull();
    expect(throttle.fail('10.0.1.1', true).lock).toEqual({ kind: 'edge', ms: EDGE_WINDOW_MS });
    expect(throttle.lockOf('10.9.9.9', true)?.kind).toBe('edge');
    // 맥 안은 막지 않는다
    expect(throttle.lockOf('127.0.0.1', false)).toBeNull();
    tick(EDGE_WINDOW_MS + 1);
    expect(throttle.lockOf('10.9.9.9', true)).toBeNull();
  });

  it('한 시간보다 오래된 바깥 실패는 세지 않는다', () => {
    const { throttle, tick } = setup();
    for (let i = 0; i < EDGE_MAX_FAILS - 1; i += 1) throttle.fail(`10.0.0.${i}`, true);
    tick(EDGE_WINDOW_MS + 1);
    expect(throttle.fail('10.0.1.1', true).lock).toBeNull();
  });

  it('잠금 안내 문구', () => {
    expect(lockMessage({ kind: 'ip', ms: LOCK_MS }, true)).toBe('5번 틀려서 10분 동안 로그인할 수 없어요');
    expect(lockMessage({ kind: 'ip', ms: 61_000 }, false)).toBe('5번 틀려서 로그인할 수 없어요 · 2분 뒤에 다시 시도하세요');
    expect(lockMessage({ kind: 'edge', ms: EDGE_WINDOW_MS }, true)).toContain('맥에서는 그대로 들어올 수 있어요');
  });
});
