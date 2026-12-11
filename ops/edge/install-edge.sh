#!/bin/bash
# 집 PC 공용 Caddy에 Hub 바깥 접속 조각(ops/edge/hub.caddy)을 넣는다 (HB-61). 맥북에서 실행한다.
#
#   ops/edge/install-edge.sh          조각 넣기 (바뀐 것이 없으면 그대로)
#   ops/edge/install-edge.sh remove   조각 빼기 (바깥 접속 끄기)
#
# 집 서버 규칙(pixel-studio-server README):
#  - 조각은 edge-site로만 넣고 뺀다. 공용 설정 전체를 검사하고 틀리면 되돌린다.
#  - DNS가 집 PC를 가리킨 뒤에만 넣는다. 아니면 인증서 발급이 실패하고 Let's Encrypt 실패 한도에 걸린다.
#  - 공용 /tmp에서는 내가 만든 폴더만 지운다.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd -P)"
# 집 PC에 붙는 ssh 이름 (~/.ssh/config의 Host)
pc="${HUB_EDGE_SSH:-ai-pc}"
domain="hub.pixelstudiohq.com"
# 집 공유기의 DDNS 이름. 우리 도메인은 이 이름을 CNAME으로 가리킨다.
ddns="pixelstudio.iptime.org"
# pixelstudiohq.com의 DNS(가비아). 캐시를 거치지 않고 바로 묻는다.
authority="ns.gabia.co.kr"

if [[ "${1:-}" == remove ]]; then
  ssh "$pc" "edge-site remove hub"
  exit 0
fi

# 가비아는 CNAME만 답하고 iptime.org의 IP는 알려 주지 않는다. 그래서 CNAME이 DDNS 이름인지,
# 그 DDNS 이름이 IP로 풀리는지를 따로 본다.
want="$(dig +short "$ddns" | tail -1)"
got="$(dig +short CNAME "$domain" "@$authority" | tail -1)"
if [[ -z "$want" || "${got%.}" != "$ddns" ]]; then
  echo "!! $domain이 아직 집 PC($ddns → ${want:-?})를 가리키지 않습니다 (가비아 CNAME: ${got:-없음})." >&2
  echo "   가비아 DNS에 CNAME hub → $ddns. 를 넣고 반영된 뒤에 다시 실행하세요." >&2
  exit 1
fi

tmp="$(ssh "$pc" 'mktemp -d /tmp/hub-edge.XXXXXX')"
trap 'ssh "$pc" "rm -rf -- '"$tmp"'"' EXIT
scp -q "$here/hub.caddy" "$pc:$tmp/hub.caddy"
ssh "$pc" "edge-site install hub $tmp/hub.caddy"
echo "넣었습니다. 확인: curl -s https://$domain/health"
