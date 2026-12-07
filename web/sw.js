// 서비스 워커: 아무것도 저장하지 않는다 (옛 숫자를 보여 주지 않게).
// 페이지를 받지 못하면 휴대폰 인터넷 문제인지 서버 문제인지 구분해 알린다. 서버 오류(5xx)·한도 초과(429)도 안내 화면으로.
const page = (title, body) => new Response(
  '<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>확인 불가</title></head>' +
  '<body style="font-family:system-ui,sans-serif;padding:32px;line-height:1.6"><h2>' + title + '</h2><p>' + body + '</p>' +
  '<button onclick="location.reload()">다시 시도</button></body></html>',
  { headers: { "Content-Type": "text/html; charset=utf-8" } });
const offline = () => page("휴대폰이 인터넷에 연결되어 있지 않아요", "지금 인원을 확인할 수 없어요. 인터넷에 연결되면 다시 열어 주세요.");
const server = () => page("인원 서버에 연결할 수 없어요", "지금 인원을 확인할 수 없어요. 잠시 뒤 다시 열어 주세요.");
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  if (e.request.mode !== "navigate") return;
  e.respondWith(fetch(e.request)
    .then((r) => (r.status >= 500 || r.status === 429 ? server() : r))
    .catch(() => (self.navigator.onLine === false ? offline() : server())));
});
