# Hub 바깥 접속 (HB-61)

맥북 밖(회사 PC, 휴대폰, 남의 컴퓨터)에서 브라우저만으로 Hub를 연다. 주소는 `https://hub.pixelstudiohq.com`이다.

## 구조

```
브라우저 ──https──▶ 집 PC 공용 Caddy (443, 인증서) ──Tailscale──▶ 맥북 Hub 바깥 입구 (100.101.50.66:2425)
```

- **Hub는 맥북에서만 돈다.** 집 PC는 https를 풀어 맥북에 넘기기만 한다. Hub 데이터는 집 PC에 남지 않는다.
- 집 공유기는 원래대로 443만 집 PC로 넘긴다. **새로 여는 포트는 없다.** 2424·2425를 공유기에서 맥북으로 넘기지 않는다.
- 맥북이 집 밖에 있어도 Tailscale이 켜져 있으면 이어진다.
- 맥북이 꺼지거나 잠들면 열리지 않는다. 그때 Caddy가 "Hub에 닿지 않아요" 화면을 보인다. 집 PC나 집 인터넷이 멈춰도 열리지 않는다.

## 지키는 것 (서버 코드)

Hub는 맥 안 주소(`127.0.0.1:2424`)와 바깥 입구를 따로 연다. 바깥 입구로 들어온 요청은 '바깥 요청'으로 본다.

| 항목 | 맥 안 (127.0.0.1:2424) | 바깥 (hub.pixelstudiohq.com) |
|---|---|---|
| Hub 토큰 (`X-Hub-Token`, hook·MCP·스크립트) | 받는다 | **받지 않는다**. 토큰이 새어도 밖에서는 못 쓴다 |
| 로그인 | 비밀번호 (정하기 전에는 토큰) | **비밀번호만**. 정하기 전에는 바깥 로그인을 받지 않는다 |
| 로그인 쿠키 | `HttpOnly; SameSite=Strict` | 여기에 `Secure`를 더한다 |
| 데이터를 바꾸는 요청의 출처(Origin) | 요청을 받은 `http://` 주소 | `HUB_EDGE_ORIGINS`에 적은 https 주소만 |
| 실시간 연결(ws) | 토큰 또는 쿠키 | Origin이 바깥 주소이고 쿠키가 있어야 한다 |
| 로그인 잠금 | IP마다: 5번 틀리면 10분 | IP마다 5번/10분 + 바깥 전체에서 한 시간에 30번 틀리면 바깥 로그인만 한 시간 막는다 |

- 입구는 `HUB_EDGE_PEERS`(집 PC의 Tailscale 주소)에서 온 연결만 받고 나머지는 바로 끊는다.
- 잠금을 거는 IP는 공용 Caddy가 붙인 `X-Forwarded-For`의 마지막 값이다. 입구가 집 PC 연결만 받으므로 이 값을 믿는다.
- 비밀번호는 12자 이상만 정할 수 있다. `pnpm hub:password`(또는 `bash ops/set-password.sh`)로 정한다.
- 잠금은 메모리에만 있어 Hub를 다시 띄우면 풀린다.

코드: `apps/server/src/common/edge.ts`(입구, 바깥 요청 판별, IP, 출처), `apps/server/src/modules/auth/login-throttle.ts`(잠금), `apps/server/src/common/token.guard.ts`, `apps/server/src/modules/realtime/realtime.gateway.ts`.

## 켜기

1. **DNS**: 가비아에서 `hub.pixelstudiohq.com`을 CNAME으로 `pixelstudio.iptime.org.`에 잇는다.
2. **비밀번호**: 맥북 터미널에서 `bash ops/set-password.sh` (12자 이상).
3. **맥북 설정**: `~/.hub/hub.env`에 적는다. `ops/hub-server.sh`가 Hub를 띄우기 전에 읽는다. 저장소에는 넣지 않는다.
   ```sh
   # 맥북의 Tailscale 주소와 바깥 입구 포트
   HUB_EDGE_LISTEN=100.101.50.66:2425
   # 집 PC(공용 Caddy)의 Tailscale 주소. 이 밖의 연결은 끊는다
   HUB_EDGE_PEERS=100.92.109.34
   # 브라우저에 보이는 바깥 주소
   HUB_EDGE_ORIGINS=https://hub.pixelstudiohq.com
   ```
   - 셋 중 하나라도 빠지거나 틀리면 Hub가 시작을 멈춘다. 잘못 열리지 않게 하려는 것이다.
   - 로그인 직후 Tailscale이 아직 주소를 받지 못했으면 입구는 30초마다 다시 열어 본다. 맥 안 주소는 영향을 받지 않는다.
4. **Hub 다시 띄우기**: `corepack pnpm hub:install` 또는 `launchctl kickstart -k gui/$(id -u)/com.claude-hub.server`. 로그에 `바깥 입구: 100.101.50.66:2425`가 찍힌다.
5. **공용 Caddy에 조각 넣기**: `ops/edge/install-edge.sh`. 가비아 DNS가 집 PC를 가리킬 때만 `edge-site install hub`로 넣는다(인증서 발급 실패 한도를 피하려고).
6. **확인**: `curl -s https://hub.pixelstudiohq.com/health`가 응답하고, 브라우저에서 비밀번호로 로그인된다.

## 끄기

- 잠깐 끄기: `ops/edge/install-edge.sh remove`로 공용 Caddy 조각을 뺀다.
- 완전히 끄기: 조각을 빼고, `~/.hub/hub.env`에서 `HUB_EDGE_*` 줄을 지운 뒤 Hub를 다시 띄운다.

## 참고

- 공용 Caddy 조각: `ops/edge/hub.caddy`. 집 서버 규칙은 pixel-studio-server의 README를 따른다.
- 바깥 감시(Better Stack)는 달지 않는다. 맥북이 잠들 때마다 알림이 가기 때문이다.
- 맥북 Tailscale 주소가 바뀌면 `hub.env`와 `ops/edge/hub.caddy` 둘 다 고친다.
